import { Injectable, Logger } from '@nestjs/common';
import type { Session, User } from '@supabase/supabase-js';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  ChangePasswordDto,
  RegisterDto,
  LoginDto,
  ForgotPasswordDto,
  ResetPasswordDto,
} from './dto/auth.dto';
import {
  UnauthorizedError,
  BusinessRuleError,
  ConflictError,
  AppError,
  ForbiddenError,
  ServiceUnavailableError,
} from '../../common/errors/app.error';
import { ErrorCode } from '../../common/constants/error-codes';
import { resolveUiMode } from '../../common/utils/age.util';
import { PENDING_DELETION_STATUS } from '../../common/constants/account-status';
import { HttpStatus } from '@nestjs/common';
import { ProfilesRepository } from '../profiles/profiles.repository';
import { SessionsService } from './sessions.service';
import { SingleDeviceService } from './single-device.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly profilesRepository: ProfilesRepository,
    private readonly sessions: SessionsService,
    private readonly singleDevice: SingleDeviceService,
  ) {}

  async register(dto: RegisterDto) {
    const uiMode = resolveUiMode(
      new Date(`${dto.dateOfBirth}T00:00:00.000Z`),
      dto.uiMode,
    );
    // Public signUp accepts either email or phone. Admin creation stores both
    // on one Auth identity and runs the profile trigger in that transaction.
    const { data, error } = await this.supabaseService
      .getAdminAuthClient()
      .auth.admin.createUser({
        email: dto.email,
        phone: dto.phoneNumber,
        password: dto.password,
        email_confirm: true,
        phone_confirm: true,
        user_metadata: {
          full_name: dto.fullName,
          phone_number: dto.phoneNumber,
          gender: dto.gender,
          date_of_birth: dto.dateOfBirth,
          ui_mode: uiMode,
        },
      });

    if (error) {
      if (this.isDuplicateAccountError(error.code, error.message)) {
        throw new ConflictError(
          'Email hoặc số điện thoại đã được sử dụng',
          ErrorCode.USER_ALREADY_EXISTS,
        );
      }
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Không thể đăng ký tài khoản lúc này',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    if (!data.user) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Không thể đăng ký tài khoản lúc này',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return {
      user: {
        id: data.user.id,
        email: data.user.email,
        phoneNumber: dto.phoneNumber,
        fullName: dto.fullName,
        gender: dto.gender,
        dateOfBirth: dto.dateOfBirth,
        uiMode,
      },
      session: null,
    };
  }

  async login(dto: LoginDto) {
    const authClient = this.supabaseService.getAuthClient();
    let email: string;
    let expectedUserId: string | undefined;
    if ('email' in dto) {
      email = dto.email;
    } else {
      const account = await this.resolvePhoneAccount(dto.phoneNumber);
      email = account.email;
      expectedUserId = account.id;
    }

    const { data, error } = await authClient.auth.signInWithPassword({
      email,
      password: dto.password,
    });

    if (
      error ||
      !data.session ||
      !data.user ||
      ('phoneNumber' in dto &&
        (data.user.id !== expectedUserId ||
          data.user.phone?.replace(/^\+/, '') !== dto.phoneNumber.slice(1)))
    ) {
      this.invalidCredentials();
    }

    // The password was right, so a session is open: it must not outlive a
    // sign-in that stops at the code, at an SOS or at an error.
    try {
      const result = await this.completeLogin(dto, data.user, data.session);
      if (result.status !== 'signed_in') {
        await this.closeQuietly(data.session.access_token);
      }
      return result;
    } catch (error) {
      await this.closeQuietly(data.session.access_token);
      throw error;
    }
  }

  private async completeLogin(dto: LoginDto, user: User, session: Session) {
    const profile = await this.profilesRepository.findProfileById(user.id);
    if (!profile) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Không thể tải trạng thái tài khoản',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    const pendingDeletion = profile.accountStatus === PENDING_DELETION_STATUS;
    if (profile.accountStatus !== 'active' && !pendingDeletion) {
      this.loginRefused();
    }

    const step = await this.singleDevice.signIn(
      user.id,
      session.access_token,
      dto,
    );
    if (step.status !== 'signed_in') return step;

    // Signing in during the 30-day wait takes the deletion request back.
    const deletionCancelled =
      pendingDeletion &&
      (await this.profilesRepository.cancelDeletion(user.id, new Date()));
    if (pendingDeletion && !deletionCancelled) this.loginRefused();

    return {
      status: 'signed_in' as const,
      user: {
        id: user.id,
        email: user.email,
        fullName: profile.fullName || '',
        avatarUrl: profile.avatarUrl || null,
        uiMode: profile.uiMode,
        dateOfBirth: profile.dateOfBirth?.toISOString().slice(0, 10) ?? null,
      },
      deletionCancelled,
      session: {
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        expiresIn: session.expires_in,
        tokenType: session.token_type,
      },
    };
  }

  private loginRefused(): never {
    throw new ForbiddenError(
      'Tài khoản không được phép đăng nhập',
      ErrorCode.ACCESS_DENIED,
    );
  }

  private async closeQuietly(accessToken: string) {
    try {
      await this.closeSession(accessToken);
    } catch {
      this.logger.warn('An unfinished sign-in left its session open');
    }
  }

  private async resolvePhoneAccount(phoneNumber: string) {
    const profile =
      await this.profilesRepository.findProfileByPhoneNumber(phoneNumber);
    if (!profile) this.invalidCredentials();

    // Phone is an account identifier while SMS verification is unavailable.
    // Auth remains authoritative for its binding, password and email status.
    const { data, error } = await this.supabaseService
      .getAdminAuthClient()
      .auth.admin.getUserById(profile.id);
    if (
      error ||
      !data.user?.email ||
      data.user.id !== profile.id ||
      data.user.phone?.replace(/^\+/, '') !== phoneNumber.slice(1)
    ) {
      this.invalidCredentials();
    }
    return { id: data.user.id, email: data.user.email };
  }

  private invalidCredentials(): never {
    this.logger.warn('Failed login attempt');
    throw new UnauthorizedError(
      'Email, số điện thoại hoặc mật khẩu không chính xác',
      ErrorCode.INVALID_CREDENTIALS,
    );
  }

  async refreshSession(refreshToken: string) {
    const client = this.supabaseService.getAuthClient();

    const { data, error } = await client.auth.refreshSession({
      refresh_token: refreshToken,
    });

    // Only an explicit rejection may cause the mobile app to drop its tokens.
    if (error && [400, 401, 403, 422].includes(error.status ?? 0)) {
      throw new UnauthorizedError(
        'Refresh token không hợp lệ hoặc đã hết hạn',
        ErrorCode.TOKEN_EXPIRED,
      );
    }
    if (error || !data.session) {
      throw new ServiceUnavailableError();
    }

    const profile = await this.profilesRepository.findProfileById(
      data.session.user.id,
    );
    if (profile?.accountStatus !== 'active') {
      throw new ForbiddenError(
        'Tài khoản không được phép đăng nhập',
        ErrorCode.ACCESS_DENIED,
      );
    }
    return {
      session: {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        expiresIn: data.session.expires_in,
        tokenType: data.session.token_type,
      },
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const client = this.supabaseService.getAuthClient();

    const { error } = await client.auth.resetPasswordForEmail(dto.email);
    if (error) {
      this.logger.warn(
        'Password-reset request was not accepted by auth provider',
      );
    }

    // Always return success to prevent email enumeration attacks
    return {
      message:
        'Nếu email tồn tại trong hệ thống, hướng dẫn đặt lại mật khẩu đã được gửi.',
    };
  }

  async resetPassword(userId: string, dto: ResetPasswordDto) {
    // The provider signs every device out with the old password.
    await this.singleDevice.assertNoSos(userId);
    const client = this.supabaseService.getAdminAuthClient();

    const { error } = await client.auth.admin.updateUserById(userId, {
      password: dto.password,
    });

    if (error) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Không thể cập nhật mật khẩu lúc này',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    // The password is changed: a failure below must not report otherwise.
    try {
      await this.profilesRepository.markPasswordChanged(userId);
    } catch {
      this.logger.warn('Password-change time was not saved after a reset');
    }
    try {
      // The provider ended the sessions: stop their pushes and sockets.
      await this.sessions.signOutEverywhere(userId);
    } catch {
      this.logger.warn('Sign-out after a completed password reset failed');
    }

    return {
      message: 'Đặt lại mật khẩu thành công.',
    };
  }

  /**
   * Checks the current password, then changes it as the user themself: the
   * provider keeps the calling session and revokes every other one. The admin
   * API used by [resetPassword] would sign this device out as well.
   */
  async changePassword(
    user: AuthUser,
    accessToken: string,
    dto: ChangePasswordDto,
  ) {
    if (dto.newPassword === dto.currentPassword) this.passwordUnchanged();
    const checkToken = await this.openCheckSession(user, dto.currentPassword);

    const failure = await this.supabaseService.updateOwnPassword(
      accessToken,
      dto,
    );
    if (failure) {
      // The check above opened a session; success revokes it, this does not.
      await this.closeSession(checkToken);
      if (failure === 'same_password') this.passwordUnchanged();
      this.logger.warn(`Password change was refused: ${failure}`);
      if (failure === 'unreachable') throw new ServiceUnavailableError();
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Không thể cập nhật mật khẩu lúc này',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    try {
      await this.profilesRepository.markPasswordChanged(user.id);
      // The provider ended the other sessions: stop their pushes and sockets.
      if (user.sessionId) await this.sessions.signOutOthers(user);
    } catch {
      this.logger.warn('Follow-up of a completed password change failed');
    }
    return { message: 'Đổi mật khẩu thành công.' };
  }

  /** Throws CURRENT_PASSWORD_INCORRECT unless [password] is the user's. */
  async assertPassword(user: AuthUser, password: string): Promise<void> {
    await this.closeSession(await this.openCheckSession(user, password));
  }

  /** Ends the extra session that a password or code check opened. */
  async closeSession(accessToken: string): Promise<void> {
    await this.supabaseService
      .getAdminAuthClient()
      .auth.admin.signOut(accessToken, 'local');
  }

  /** Checking a password means signing in with it: returns that token. */
  private async openCheckSession(user: AuthUser, password: string) {
    if (!user.email) throw new ServiceUnavailableError();
    const { data, error } = await this.supabaseService
      .getAuthClient()
      .auth.signInWithPassword({ email: user.email, password });
    if (error && error.status !== 400) {
      this.logger.warn('Current password could not be checked');
      throw new ServiceUnavailableError();
    }
    // Not a 401: the app would take that for an expired session.
    if (error || !data.session || data.user?.id !== user.id) {
      throw new BusinessRuleError(
        ErrorCode.CURRENT_PASSWORD_INCORRECT,
        'Mật khẩu hiện tại không đúng',
      );
    }
    return data.session.access_token;
  }

  private passwordUnchanged(): never {
    throw new BusinessRuleError(
      ErrorCode.PASSWORD_UNCHANGED,
      'Mật khẩu mới phải khác mật khẩu hiện tại',
    );
  }

  async logout(user: AuthUser, accessToken: string): Promise<void> {
    const { error } = await this.supabaseService
      .getAdminAuthClient()
      .auth.admin.signOut(accessToken, 'local');
    this.supabaseService.invalidateToken(accessToken);
    if (error) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Không thể đăng xuất lúc này',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    await this.singleDevice.signedOut(user.id, user.sessionId);
  }

  private isDuplicateAccountError(code?: string, message?: string): boolean {
    const normalizedCode = code?.toLowerCase() || '';
    const normalizedMessage = message?.toLowerCase() || '';
    return (
      normalizedCode.includes('already') ||
      normalizedCode.includes('exists') ||
      normalizedMessage.includes('already registered') ||
      normalizedMessage.includes('already exists')
    );
  }
}
