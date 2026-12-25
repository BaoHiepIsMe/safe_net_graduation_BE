import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { ErrorCode } from '../../common/constants/error-codes';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  AppError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
} from '../../common/errors/app.error';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { AuthService } from '../auth/auth.service';
import { SessionsService } from '../auth/sessions.service';
import { AppRatingsService } from '../app-ratings/app-ratings.service';
import { SingleDeviceService } from '../auth/single-device.service';
import {
  CONTACT_CODE_RESEND_SECONDS,
  DELETION_WAIT_DAYS,
  EXPORT_LOCATION_LIMIT,
  EXPORT_SECTION_LIMIT,
} from './account.constants';
import { AccountRepository } from './account.repository';
import type {
  AccountDeletionDto,
  ConfirmContactChangeDto,
  ContactChangeDto,
} from './dto/account.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly repository: AccountRepository,
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly supabase: SupabaseService,
    private readonly singleDevice: SingleDeviceService,
    private readonly ratings: AppRatingsService,
  ) {}

  async security(user: AuthUser) {
    const security = await this.repository.security(user.id);
    return {
      email: user.email ?? null,
      phoneNumber: international(user.phone),
      emailVerified: security.emailVerifiedAt !== null,
      phoneVerified: security.phoneVerifiedAt !== null,
      passwordChangedAt: security.passwordChangedAt,
      ownedFamilies: security.ownedFamilies.map((family) => ({
        id: family.id,
        name: family.familyName,
      })),
    };
  }

  /**
   * Checks the password, then has the provider send a 6-digit code. Nothing
   * changes until [confirmContactChange] is given that code.
   */
  async requestContactChange(
    user: AuthUser,
    accessToken: string,
    dto: ContactChangeDto,
  ) {
    const current =
      dto.channel === 'email' ? user.email : international(user.phone);
    if (current === dto.value) {
      throw new BusinessRuleError(
        ErrorCode.CONTACT_UNCHANGED,
        'Liên hệ mới phải khác liên hệ hiện tại',
      );
    }
    await this.auth.assertPassword(user, dto.password);
    if (
      await this.repository.contactTaken(
        user.id,
        dto.channel === 'email'
          ? { email: dto.value }
          : { phoneNumber: dto.value },
      )
    ) {
      this.contactTaken();
    }

    const { error, user: updated } = await this.supabase.updateOwnUser(
      accessToken,
      { [dto.channel]: dto.value },
    );
    if (error) this.codeNotSent(error);

    // A provider set to auto-confirm changes it at once and sends no code.
    const applied =
      dto.channel === 'email' ? updated?.email : international(updated?.phone);
    if (applied === dto.value) {
      await this.saveContact(user.id, dto.channel, dto.value, null);
      this.supabase.invalidateToken(accessToken);
      return { status: 'changed' as const, resendAfterSeconds: 0 };
    }
    return {
      status: 'code_sent' as const,
      resendAfterSeconds: CONTACT_CODE_RESEND_SECONDS,
    };
  }

  async confirmContactChange(
    user: AuthUser,
    accessToken: string,
    dto: ConfirmContactChangeDto,
  ) {
    const { data, error } = await this.supabase.getAuthClient().auth.verifyOtp(
      dto.channel === 'phone'
        ? { phone: dto.value, token: dto.code, type: 'phone_change' }
        : {
            email: dto.sentToCurrent ? (user.email ?? '') : dto.value,
            token: dto.code,
            type: 'email_change',
          },
    );
    if (error && (!error.status || error.status >= 500)) {
      throw new ServiceUnavailableError();
    }
    if (error) this.codeInvalid();

    // "Secure email change" also wants the code sent to the current address.
    if (!data.session) return { status: 'current_code_required' as const };

    await this.auth.closeSession(data.session.access_token);
    if (data.user?.id !== user.id) this.codeInvalid();
    await this.saveContact(user.id, dto.channel, dto.value, new Date());
    this.supabase.invalidateToken(accessToken);
    return { status: 'changed' as const };
  }

  /** Locks the account now; it is erased after 30 days without a sign-in. */
  async requestDeletion(
    user: AuthUser,
    dto: AccountDeletionDto,
    now = new Date(),
  ) {
    await this.auth.assertPassword(user, dto.password);
    const deletionDueAt = new Date(now.getTime() + DELETION_WAIT_DAYS * DAY_MS);
    const outcome = await this.repository.requestDeletion(
      user.id,
      now,
      deletionDueAt,
      dto.reason ?? null,
    );
    if (outcome === 'owner') {
      throw new BusinessRuleError(
        ErrorCode.ACCOUNT_OWNS_FAMILY,
        'Hãy chuyển quyền chủ nhóm hoặc giải tán gia đình trước khi xóa tài khoản',
      );
    }
    if (outcome === 'sos_active') {
      throw new BusinessRuleError(
        ErrorCode.ACCOUNT_HAS_ACTIVE_SOS,
        'Bạn đang có SOS chưa kết thúc. Hãy kết thúc SOS trước khi xóa tài khoản',
      );
    }
    if (outcome === 'child') {
      throw new ForbiddenError(
        'Trẻ em không thể tự xóa tài khoản khi đang ở trong gia đình',
        ErrorCode.CHILD_CANNOT_LEAVE_FAMILY,
      );
    }
    await this.sessions.signOutEverywhere(user.id);
    await this.singleDevice.signedOut(user.id);
    return { deletionDueAt };
  }

  async exportData(userId: string, now = new Date()) {
    const data = await this.repository.exportData(userId);
    const truncated = Object.entries(data)
      .filter(
        ([section, rows]) =>
          Array.isArray(rows) &&
          rows.length >=
            (section === 'locations'
              ? EXPORT_LOCATION_LIMIT
              : EXPORT_SECTION_LIMIT),
      )
      .map(([section]) => section);
    const { rating } = await this.ratings.read(userId);
    return { exportedAt: now, truncated, ...data, appRating: rating };
  }

  private async saveContact(
    userId: string,
    channel: ContactChangeDto['channel'],
    value: string,
    verifiedAt: Date | null,
  ) {
    try {
      await this.repository.saveContact(
        userId,
        channel === 'email'
          ? { email: value, emailVerifiedAt: verifiedAt }
          : { phoneNumber: value, phoneVerifiedAt: verifiedAt },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        this.contactTaken();
      }
      throw error;
    }
  }

  private codeNotSent(providerCode: string): never {
    if (['email_exists', 'phone_exists'].includes(providerCode)) {
      this.contactTaken();
    }
    if (providerCode.startsWith('over_')) {
      throw new AppError(
        ErrorCode.RATE_LIMIT_EXCEEDED,
        'Vừa gửi mã xong; vui lòng đợi một phút rồi thử lại',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.logger.warn(`Contact change code was not sent: ${providerCode}`);
    throw new AppError(
      ErrorCode.CONTACT_CODE_NOT_SENT,
      'Chưa gửi được mã xác thực tới liên hệ này',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  private codeInvalid(): never {
    throw new BusinessRuleError(
      ErrorCode.CONTACT_CODE_INVALID,
      'Mã xác thực không đúng hoặc đã hết hạn',
    );
  }

  private contactTaken(): never {
    throw new ConflictError(
      'Email hoặc số điện thoại đã được sử dụng',
      ErrorCode.USER_ALREADY_EXISTS,
    );
  }
}

/** The provider stores phone numbers without the leading "+". */
function international(phone: string | undefined): string | null {
  return phone ? `+${phone.replace(/^\+/, '')}` : null;
}
