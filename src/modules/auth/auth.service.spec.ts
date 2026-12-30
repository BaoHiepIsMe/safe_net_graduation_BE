import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import {
  AppError,
  ConflictError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../../common/errors/app.error';
import { ErrorCode } from '../../common/constants/error-codes';
import { ProfilesRepository } from '../profiles/profiles.repository';
import { SessionsService } from './sessions.service';
import { SingleDeviceService } from './single-device.service';

describe('AuthService', () => {
  const registration = {
    email: 'test@safenet.vn',
    password: 'password123',
    phoneNumber: '+84912345678',
    fullName: 'Test User',
    gender: 'female' as const,
    dateOfBirth: '2000-02-29',
  };
  let service: AuthService;
  let authClient: any;
  let adminClient: any;
  let profilesRepository: any;
  let updateOwnPassword: jest.Mock;
  let sessions: any;
  let singleDevice: any;

  beforeEach(async () => {
    authClient = {
      auth: {
        resend: jest.fn().mockResolvedValue({ error: null }),
        signInWithPassword: jest.fn(),
        refreshSession: jest.fn(),
        resetPasswordForEmail: jest.fn(),
      },
    };
    adminClient = {
      auth: {
        admin: {
          createUser: jest.fn(),
          getUserById: jest.fn().mockResolvedValue({
            data: {
              user: {
                id: 'usr-1',
                email: registration.email,
                phone: '84912345678',
              },
            },
            error: null,
          }),
          updateUserById: jest.fn(),
          signOut: jest.fn(),
        },
      },
    };
    profilesRepository = {
      findProfileByPhoneNumber: jest.fn().mockResolvedValue({ id: 'usr-1' }),
      findProfileById: jest.fn().mockResolvedValue({
        fullName: 'Test User',
        avatarUrl: null,
        accountStatus: 'active',
      }),
      markPasswordChanged: jest.fn().mockResolvedValue(undefined),
      cancelDeletion: jest.fn().mockResolvedValue(true),
    };
    singleDevice = {
      signIn: jest.fn().mockResolvedValue({ status: 'signed_in' }),
      signedOut: jest.fn().mockResolvedValue(undefined),
      assertNoSos: jest.fn().mockResolvedValue(undefined),
    };
    sessions = {
      signOutOthers: jest.fn().mockResolvedValue(undefined),
      signOutEverywhere: jest.fn().mockResolvedValue(undefined),
    };

    updateOwnPassword = jest.fn().mockResolvedValue(null);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: SupabaseService,
          useValue: {
            invalidateToken: jest.fn(),
            updateOwnPassword,
            getAuthClient: () => authClient,
            getAdminAuthClient: () => adminClient,
          },
        },
        {
          provide: ProfilesRepository,
          useValue: profilesRepository,
        },
        { provide: SessionsService, useValue: sessions },
        { provide: SingleDeviceService, useValue: singleDevice },
      ],
    }).compile();
    service = module.get(AuthService);
  });

  it.each([0, 408, 429, 500, 503])(
    'does not expire the session for temporary refresh failure %i',
    async (status) => {
      authClient.auth.refreshSession.mockResolvedValue({
        data: { session: null },
        error: { status },
      });

      await expect(service.refreshSession('refresh')).rejects.toBeInstanceOf(
        ServiceUnavailableError,
      );
    },
  );

  describe('signing in while the account waits to be erased', () => {
    beforeEach(() => {
      authClient.auth.signInWithPassword.mockResolvedValue({
        data: {
          user: { id: 'usr-1', email: registration.email },
          session: { access_token: 'a', refresh_token: 'r' },
        },
        error: null,
      });
      profilesRepository.findProfileById.mockResolvedValue({
        id: 'usr-1',
        accountStatus: 'pending_deletion',
      });
    });
    const login = () =>
      service.login({
        email: registration.email,
        password: registration.password,
      });

    it('cancels the request and says so', async () => {
      await expect(login()).resolves.toMatchObject({ deletionCancelled: true });
      expect(profilesRepository.cancelDeletion).toHaveBeenCalledWith(
        'usr-1',
        expect.any(Date),
      );
    });

    it('is refused once the 30 days are over', async () => {
      profilesRepository.cancelDeletion.mockResolvedValue(false);
      await expect(login()).rejects.toMatchObject({
        code: ErrorCode.ACCESS_DENIED,
      });
    });

    it('never reopens an account closed for another reason', async () => {
      profilesRepository.findProfileById.mockResolvedValue({
        id: 'usr-1',
        accountStatus: 'deleted',
      });
      await expect(login()).rejects.toMatchObject({
        code: ErrorCode.ACCESS_DENIED,
      });
      expect(profilesRepository.cancelDeletion).not.toHaveBeenCalled();
    });
  });

  it('reports an invalid refresh token as expired', async () => {
    authClient.auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: { status: 400, code: 'refresh_token_not_found' },
    });

    await expect(service.refreshSession('refresh')).rejects.toMatchObject({
      code: ErrorCode.TOKEN_EXPIRED,
    });
  });

  it('registers through Supabase Auth and relies on the database trigger', async () => {
    adminClient.auth.admin.createUser.mockResolvedValue({
      data: {
        user: {
          id: 'usr-1',
          email: 'test@safenet.vn',
          identities: [{ id: 'identity-1' }],
        },
        session: null,
      },
      error: null,
    });

    const result = await service.register({
      ...registration,
      email: 'test@safenet.vn',
      password: 'password123',
      fullName: 'Test User',
    });

    expect(result.user.id).toBe('usr-1');
    expect(adminClient.auth.admin.createUser).toHaveBeenCalledWith({
      email: registration.email,
      phone: registration.phoneNumber,
      password: registration.password,
      email_confirm: true,
      phone_confirm: true,
      user_metadata: {
        full_name: registration.fullName,
        phone_number: registration.phoneNumber,
        gender: registration.gender,
        date_of_birth: registration.dateOfBirth,
        ui_mode: 'adult',
      },
    });
    expect(result).toEqual({
      user: {
        id: 'usr-1',
        email: registration.email,
        phoneNumber: registration.phoneNumber,
        fullName: registration.fullName,
        gender: registration.gender,
        dateOfBirth: registration.dateOfBirth,
        uiMode: 'adult',
      },
      session: null,
    });
    expect(authClient.auth.resend).not.toHaveBeenCalled();
  });

  it('forces kid uiMode for <13 and defaults assisted for >=60 on register', async () => {
    adminClient.auth.admin.createUser.mockResolvedValue({
      data: {
        user: {
          id: 'usr-1',
          email: 'test@safenet.vn',
          identities: [{ id: 'identity-1' }],
        },
        session: null,
      },
      error: null,
    });

    const childResult = await service.register({
      ...registration,
      dateOfBirth: '2018-01-01',
      uiMode: 'adult',
    });
    expect(childResult.user.uiMode).toBe('kid');

    const elderResult = await service.register({
      ...registration,
      dateOfBirth: '1950-01-01',
    });
    expect(elderResult.user.uiMode).toBe('assisted');
  });

  it('maps duplicate registration to a stable conflict', async () => {
    adminClient.auth.admin.createUser.mockResolvedValue({
      data: { user: null, session: null },
      error: { code: 'user_already_exists', message: 'provider text' },
    });

    await expect(
      service.register({
        ...registration,
        email: 'test@safenet.vn',
        password: 'password123',
        fullName: 'Test User',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('maps a provider registration error without exposing provider text', async () => {
    adminClient.auth.admin.createUser.mockResolvedValue({
      data: { user: null, session: null },
      error: { code: 'provider_failure', message: 'private provider text' },
    });

    const registration = service.register({
      email: 'test@safenet.vn',
      phoneNumber: '+84912345678',
      gender: 'female',
      dateOfBirth: '2000-02-29',
      password: 'password123',
      fullName: 'Test User',
    });

    await expect(registration).rejects.toMatchObject({
      code: ErrorCode.INTERNAL_SERVER_ERROR,
      customMessage: 'Không thể đăng ký tài khoản lúc này',
    });
    await expect(registration).rejects.toBeInstanceOf(AppError);
  });

  it('rejects a nullable provider success response', async () => {
    adminClient.auth.admin.createUser.mockResolvedValue({
      data: { user: null, session: null },
      error: null,
    });

    await expect(
      service.register({
        ...registration,
        email: 'test@safenet.vn',
        password: 'password123',
        fullName: 'Test User',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.INTERNAL_SERVER_ERROR,
      customMessage: 'Không thể đăng ký tài khoản lúc này',
    });
  });

  it.each(['email_exists', 'phone_exists'])(
    'rejects duplicate %s without updating an existing account',
    async (code) => {
      adminClient.auth.admin.createUser.mockResolvedValue({
        data: { user: null },
        error: { code },
      });
      await expect(service.register(registration)).rejects.toMatchObject({
        code: ErrorCode.USER_ALREADY_EXISTS,
      });
      expect(authClient.auth.resend).not.toHaveBeenCalled();
      expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
    },
  );

  it('logs in an active user', async () => {
    authClient.auth.signInWithPassword.mockResolvedValue({
      data: {
        user: { id: 'usr-1', email: 'test@safenet.vn' },
        session: {
          access_token: 'access',
          refresh_token: 'refresh',
          expires_in: 3600,
          token_type: 'bearer',
        },
      },
      error: null,
    });

    const result = await service.login({
      email: 'test@safenet.vn',
      password: 'password123',
    });
    expect(result).toMatchObject({
      status: 'signed_in',
      session: { accessToken: 'access' },
    });
    expect(authClient.auth.signInWithPassword).toHaveBeenCalledWith({
      email: registration.email,
      password: 'password123',
    });
    expect(adminClient.auth.admin.getUserById).not.toHaveBeenCalled();
  });

  function successfulPhoneLogin() {
    authClient.auth.signInWithPassword.mockResolvedValue({
      data: {
        user: { id: 'usr-1', email: registration.email, phone: '84912345678' },
        session: {
          access_token: 'access',
          refresh_token: 'refresh',
          expires_in: 3600,
          token_type: 'bearer',
        },
      },
      error: null,
    });
  }

  it.each([{ status: 'code_required' }, { status: 'sos_active' }])(
    'closes the session again when sign-in stops at %o',
    async (step) => {
      successfulPhoneLogin();
      adminClient.auth.admin.signOut.mockResolvedValue({ error: null });
      singleDevice.signIn.mockResolvedValue(step);
      await expect(
        service.login({
          email: registration.email,
          password: registration.password,
        }),
      ).resolves.toEqual(step);
      expect(adminClient.auth.admin.signOut).toHaveBeenCalledWith(
        'access',
        'local',
      );
    },
  );

  it('keeps a requested deletion and closes the session while the code is wrong', async () => {
    successfulPhoneLogin();
    adminClient.auth.admin.signOut.mockResolvedValue({ error: null });
    profilesRepository.findProfileById.mockResolvedValue({
      accountStatus: 'pending_deletion',
    });
    const wrong = new Error('wrong code');
    singleDevice.signIn.mockRejectedValue(wrong);
    await expect(
      service.login({
        email: registration.email,
        password: registration.password,
      }),
    ).rejects.toBe(wrong);
    expect(profilesRepository.cancelDeletion).not.toHaveBeenCalled();
    expect(adminClient.auth.admin.signOut).toHaveBeenCalledTimes(1);
  });

  it('does not reset the password while the account has an SOS going on', async () => {
    const blocked = new Error('sos');
    singleDevice.assertNoSos.mockRejectedValue(blocked);
    await expect(
      service.resetPassword('usr-1', { newPassword: 'NewPassword1!' } as never),
    ).rejects.toBe(blocked);
    expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  describe('resetting the password', () => {
    const reset = () =>
      service.resetPassword('usr-1', { password: 'NewPassword1!' });

    it('signs every device out, also when the change time is not saved', async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({ error: null });
      await expect(reset()).resolves.toMatchObject({
        message: 'Đặt lại mật khẩu thành công.',
      });
      expect(sessions.signOutEverywhere).toHaveBeenCalledWith('usr-1');

      profilesRepository.markPasswordChanged.mockRejectedValue(new Error('db'));
      await reset();
      expect(sessions.signOutEverywhere).toHaveBeenCalledTimes(2);
    });

    it('signs nobody out when the provider refuses the password', async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({
        error: { status: 500 },
      });
      await expect(reset()).rejects.toMatchObject({ code: expect.any(String) });
      expect(sessions.signOutEverywhere).not.toHaveBeenCalled();
    });

    it('stays successful when the sign-out afterwards fails', async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({ error: null });
      sessions.signOutEverywhere.mockRejectedValue(new Error('db'));
      await expect(reset()).resolves.toMatchObject({
        message: 'Đặt lại mật khẩu thành công.',
      });
    });
  });

  it('uses the Auth-owned email for phone/password login while the phone is unverified', async () => {
    successfulPhoneLogin();
    const result = await service.login({
      phoneNumber: registration.phoneNumber,
      password: registration.password,
    });
    expect(result).toMatchObject({ user: { id: 'usr-1' } });
    expect(authClient.auth.signInWithPassword).toHaveBeenCalledWith({
      email: registration.email,
      password: registration.password,
    });
    expect(adminClient.auth.admin.getUserById).toHaveBeenCalledWith('usr-1');
    expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it('rejects an unknown phone without returning account information', async () => {
    profilesRepository.findProfileByPhoneNumber.mockResolvedValue(null);
    await expect(
      service.login({
        phoneNumber: registration.phoneNumber,
        password: registration.password,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
    expect(adminClient.auth.admin.getUserById).not.toHaveBeenCalled();
    expect(authClient.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    { data: { user: null }, error: { code: 'user_not_found' } },
    {
      data: {
        user: { id: 'usr-1', email: registration.email, phone: '84987654321' },
      },
      error: null,
    },
    {
      data: {
        user: {
          id: 'another-user',
          email: registration.email,
          phone: '84912345678',
        },
      },
      error: null,
    },
    { data: { user: { id: 'usr-1', phone: '84912345678' } }, error: null },
  ])(
    'rejects a stale or inconsistent phone/Auth binding %# before password verification',
    async (result) => {
      adminClient.auth.admin.getUserById.mockResolvedValue(result);
      await expect(
        service.login({
          phoneNumber: registration.phoneNumber,
          password: registration.password,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
      expect(authClient.auth.signInWithPassword).not.toHaveBeenCalled();
    },
  );

  it.each([
    { id: 'another-user', email: registration.email, phone: '84912345678' },
    { id: 'usr-1', email: registration.email, phone: '84987654321' },
  ])(
    'rejects a binding that changes while the password request is in flight %#',
    async (user) => {
      successfulPhoneLogin();
      authClient.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user, session: { access_token: 'access' } },
        error: null,
      });
      await expect(
        service.login({
          phoneNumber: registration.phoneNumber,
          password: registration.password,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
    },
  );

  it('preserves the Supabase email-confirmation requirement during phone login', async () => {
    authClient.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { code: 'email_not_confirmed' },
    });
    await expect(
      service.login({
        phoneNumber: registration.phoneNumber,
        password: registration.password,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
    expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it('rejects phone login for an inactive profile', async () => {
    successfulPhoneLogin();
    profilesRepository.findProfileById.mockResolvedValue({
      accountStatus: 'locked',
    });
    await expect(
      service.login({
        phoneNumber: registration.phoneNumber,
        password: registration.password,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ACCESS_DENIED });
  });

  it('maps invalid credentials without exposing provider text', async () => {
    authClient.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: 'private provider text' },
    });

    await expect(
      service.login({ email: 'wrong@safenet.vn', password: 'wrong' }),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rejects a valid refresh for a suspended profile', async () => {
    authClient.auth.refreshSession.mockResolvedValue({
      data: { session: { user: { id: 'usr-1' } } },
      error: null,
    });
    profilesRepository.findProfileById.mockResolvedValue({
      accountStatus: 'suspended',
    });
    await expect(service.refreshSession('refresh')).rejects.toMatchObject({
      response: { error: { code: 'ACCESS_DENIED' } },
    });
  });

  describe('changePassword', () => {
    const user = {
      id: 'usr-1',
      email: registration.email,
      sessionId: 's1',
    };
    const dto = { currentPassword: 'Old@12345', newPassword: 'New@12345' };
    const change = (input = dto) =>
      service.changePassword(user, 'my-token', input);

    beforeEach(() => {
      authClient.auth.signInWithPassword.mockResolvedValue({
        data: {
          user: { id: 'usr-1' },
          session: { access_token: 'check-token' },
        },
        error: null,
      });
      adminClient.auth.admin.signOut.mockResolvedValue({ error: null });
    });

    it('checks the current password, then changes it as the caller', async () => {
      await expect(change()).resolves.toEqual({
        message: 'Đổi mật khẩu thành công.',
      });
      expect(authClient.auth.signInWithPassword).toHaveBeenCalledWith({
        email: registration.email,
        password: dto.currentPassword,
      });
      expect(updateOwnPassword).toHaveBeenCalledWith('my-token', dto);
      // The admin update would sign this device out too.
      expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
      expect(profilesRepository.markPasswordChanged).toHaveBeenCalledWith(
        'usr-1',
      );
      expect(sessions.signOutOthers).toHaveBeenCalledWith(user);
    });

    it('reports success even when the follow-up fails', async () => {
      sessions.signOutOthers.mockRejectedValue(new Error('db down'));
      await expect(change()).resolves.toMatchObject({
        message: 'Đổi mật khẩu thành công.',
      });
    });

    it('ends the session that a password check opened', async () => {
      await service.assertPassword(user, dto.currentPassword);
      expect(adminClient.auth.admin.signOut).toHaveBeenCalledWith(
        'check-token',
        'local',
      );
    });

    it('answers a wrong current password with 422, never 401', async () => {
      authClient.auth.signInWithPassword.mockResolvedValue({
        data: { user: null, session: null },
        error: { status: 400, code: 'invalid_credentials' },
      });
      const error = await change().catch((e: AppError) => e);
      expect(error).toMatchObject({
        code: ErrorCode.CURRENT_PASSWORD_INCORRECT,
      });
      expect((error as AppError).getStatus()).toBe(422);
      expect(updateOwnPassword).not.toHaveBeenCalled();
    });

    it.each([0, 429, 500])(
      'does not call the password wrong when the check fails with %i',
      async (status) => {
        authClient.auth.signInWithPassword.mockResolvedValue({
          data: { user: null, session: null },
          error: { status },
        });
        await expect(change()).rejects.toBeInstanceOf(ServiceUnavailableError);
        expect(updateOwnPassword).not.toHaveBeenCalled();
      },
    );

    it('refuses the same password without calling the provider', async () => {
      await expect(
        change({ ...dto, newPassword: dto.currentPassword }),
      ).rejects.toMatchObject({ code: ErrorCode.PASSWORD_UNCHANGED });
      expect(authClient.auth.signInWithPassword).not.toHaveBeenCalled();
    });

    it.each([
      ['same_password', ErrorCode.PASSWORD_UNCHANGED],
      ['unreachable', ErrorCode.DEPENDENCY_UNAVAILABLE],
      ['reauthentication_needed', ErrorCode.INTERNAL_SERVER_ERROR],
    ])(
      'closes the session of the check when refused: %s',
      async (failure, code) => {
        updateOwnPassword.mockResolvedValue(failure);
        await expect(change()).rejects.toMatchObject({ code });
        expect(adminClient.auth.admin.signOut).toHaveBeenCalledWith(
          'check-token',
          'local',
        );
      },
    );
  });

  it('revokes the current session on logout', async () => {
    adminClient.auth.admin.signOut.mockResolvedValue({ error: null });
    await expect(
      service.logout({ id: 'usr-1', sessionId: 's-1' }, 'verified-token'),
    ).resolves.toBeUndefined();
    expect(singleDevice.signedOut).toHaveBeenCalledWith('usr-1', 's-1');
    expect(adminClient.auth.admin.signOut).toHaveBeenCalledWith(
      'verified-token',
      'local',
    );
  });
});
