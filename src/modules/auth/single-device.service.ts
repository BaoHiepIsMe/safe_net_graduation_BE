import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../../common/constants/error-codes';
import { AppError, BusinessRuleError } from '../../common/errors/app.error';
import { tokenSessionId } from '../../infrastructure/supabase/supabase.service';
import { AccountSessionsRepository } from './account-sessions.repository';
import { DeviceChangeNoticesService } from './device-change-notices.service';
import type { LoginDeviceDto, LoginDto } from './dto/auth.dto';
import { LOGIN_CODE_RESEND_MS, LOGIN_CODE_TTL_MS } from './login.constants';
import { maskEmail } from './login-emails';
import { LoginEmailsService } from './login-emails.service';

export type SignInStep =
  | { status: 'signed_in' }
  | { status: 'sos_active' }
  | {
      status: 'code_required';
      challengeId: string;
      email: string;
      resendAfterSeconds: number;
      expiresInSeconds: number;
    };

/**
 * One signed-in device per account. While another device holds the account, a
 * right password only earns a code by e-mail; password and code together move
 * the account here and sign the other device out.
 */
@Injectable()
export class SingleDeviceService {
  private readonly logger = new Logger(SingleDeviceService.name);

  constructor(
    private readonly repository: AccountSessionsRepository,
    private readonly emails: LoginEmailsService,
    private readonly notices: DeviceChangeNoticesService,
    private readonly config: ConfigService,
  ) {}

  /** Called with the session that the right password has just opened. */
  async signIn(
    userId: string,
    accessToken: string,
    { device, verification }: Pick<LoginDto, 'device' | 'verification'>,
    now = new Date(),
  ): Promise<SignInStep> {
    if (!this.enabled) {
      await this.repository.openUnenforced(userId, now);
      return { status: 'signed_in' };
    }
    const sessionId = tokenSessionId(accessToken);
    if (!sessionId) throw new Error('The provider token names no session');

    const result = await this.repository.open(
      { userId, sessionId, device, answer: verification },
      now,
    );
    switch (result.outcome) {
      case 'sos_active':
        return { status: 'sos_active' };
      case 'code_required':
        if (!device) this.updateRequired();
        return this.sendCode(userId, device, now);
      case 'code_wrong':
        throw new BusinessRuleError(
          ErrorCode.LOGIN_CODE_INVALID,
          `Mã xác thực không đúng. Bạn còn ${result.attemptsLeft} lần thử`,
          { attemptsLeft: result.attemptsLeft },
        );
      case 'code_expired':
        throw new BusinessRuleError(
          ErrorCode.LOGIN_CODE_EXPIRED,
          'Mã đã hết hạn hoặc nhập sai quá nhiều lần. Hãy gửi lại mã mới',
        );
      case 'opened':
        break;
    }

    const deviceName = device?.name ?? null;
    // Awaited: the old device must be out before the new one registers.
    await this.notices.signOutOthers(
      { id: userId, sessionId },
      result.replaced && { deviceName, at: now },
    );
    if (result.deviceChanged) {
      void this.notices.announce({
        userId,
        sessionId,
        deviceName,
        at: now,
        replaced: result.replaced,
      });
    }
    return { status: 'signed_in' };
  }

  /** Lets the next device in with only the password. */
  async signedOut(userId: string, sessionId?: string) {
    if (this.enabled) await this.repository.close(userId, sessionId);
  }

  /** Signing the account out would cut off an SOS that is still going on. */
  async assertNoSos(userId: string) {
    if (this.enabled && (await this.repository.sosInProgress(userId))) {
      throw new BusinessRuleError(
        ErrorCode.LOGIN_BLOCKED_BY_SOS,
        'Tài khoản đang có SOS chưa xử lý xong. Hãy thử lại sau khi SOS kết thúc',
      );
    }
  }

  private get enabled() {
    return this.config.get<boolean>('singleDeviceLogin') === true;
  }

  private async sendCode(
    userId: string,
    device: LoginDeviceDto,
    now: Date,
  ): Promise<SignInStep> {
    const email = await this.emails.recipientEmail(userId);
    if (!email) this.codeNotSent();
    const challenge = await this.repository.createChallenge(
      userId,
      device.installationId,
      now,
    );
    if (challenge.outcome === 'limit') {
      throw new AppError(
        ErrorCode.LOGIN_CODE_LIMIT,
        'Đã gửi quá nhiều mã cho tài khoản này. Hãy thử lại sau 24 giờ',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (challenge.outcome === 'created') {
      try {
        await this.emails.sendCode(
          userId,
          challenge.code,
          device.name ?? null,
          now,
        );
      } catch {
        this.logger.warn('A sign-in code was not sent');
        await this.repository.discardChallenge(challenge.id);
        this.codeNotSent();
      }
    }
    const seconds = (until: number) =>
      Math.max(0, Math.ceil((until - now.getTime()) / 1000));
    return {
      status: 'code_required',
      challengeId: challenge.id,
      email: maskEmail(email),
      resendAfterSeconds:
        challenge.outcome === 'created'
          ? LOGIN_CODE_RESEND_MS / 1000
          : seconds(challenge.createdAt.getTime() + LOGIN_CODE_RESEND_MS),
      expiresInSeconds:
        challenge.outcome === 'created'
          ? LOGIN_CODE_TTL_MS / 1000
          : seconds(challenge.expiresAt.getTime()),
    };
  }

  private codeNotSent(): never {
    throw new AppError(
      ErrorCode.LOGIN_CODE_NOT_SENT,
      'Chưa gửi được mã tới email của bạn. Hãy thử lại sau ít phút',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  private updateRequired(): never {
    throw new BusinessRuleError(
      ErrorCode.APP_UPDATE_REQUIRED,
      'Tài khoản đang mở trên máy khác. Hãy cập nhật ứng dụng SafeNet để đăng nhập trên máy này',
    );
  }
}
