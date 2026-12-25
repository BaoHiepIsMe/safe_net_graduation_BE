import { ErrorCode } from '../../common/constants/error-codes';
import { BusinessRuleError } from '../../common/errors/app.error';
import { EXPORT_LOCATION_LIMIT } from './account.constants';
import { AccountService } from './account.service';

const user = {
  id: 'u1',
  sessionId: 's1',
  email: 'old@safenet.vn',
  phone: '84912345678',
};
const password = 'Secret@1';
const NEW_PHONE = '+84987654321';

function setup() {
  const repository = {
    security: jest.fn(),
    contactTaken: jest.fn().mockResolvedValue(false),
    saveContact: jest.fn().mockResolvedValue(undefined),
    requestDeletion: jest.fn().mockResolvedValue('requested'),
    exportData: jest.fn(),
  };
  const auth = {
    assertPassword: jest.fn().mockResolvedValue(undefined),
    closeSession: jest.fn().mockResolvedValue(undefined),
  };
  const sessions = {
    signOutEverywhere: jest.fn().mockResolvedValue(undefined),
  };
  const verifyOtp = jest.fn().mockResolvedValue({
    data: { user: { id: 'u1' }, session: { access_token: 'extra' } },
    error: null,
  });
  const supabase = {
    updateOwnUser: jest.fn().mockResolvedValue({
      error: null,
      user: { email: user.email, phone: user.phone },
    }),
    invalidateToken: jest.fn(),
    getAuthClient: () => ({ auth: { verifyOtp } }),
  };
  const singleDevice = { signedOut: jest.fn().mockResolvedValue(undefined) };
  const service = new AccountService(
    repository as never,
    auth as never,
    sessions as never,
    supabase as never,
    singleDevice as never,
    { read: jest.fn().mockResolvedValue({ rating: null }) } as never,
  );
  return {
    repository,
    auth,
    sessions,
    supabase,
    verifyOtp,
    singleDevice,
    service,
  };
}

describe('AccountService', () => {
  describe('contact change', () => {
    const phone = {
      channel: 'phone' as const,
      value: NEW_PHONE,
      password,
    };
    const code = {
      channel: 'phone' as const,
      value: NEW_PHONE,
      code: '123456',
    };

    it('checks the password before a code is sent; nothing changes yet', async () => {
      const { service, auth, supabase, repository } = setup();
      await expect(
        service.requestContactChange(user, 'tok', phone),
      ).resolves.toEqual({ status: 'code_sent', resendAfterSeconds: 60 });
      expect(auth.assertPassword).toHaveBeenCalledWith(user, password);
      expect(supabase.updateOwnUser).toHaveBeenCalledWith('tok', {
        phone: NEW_PHONE,
      });
      expect(repository.saveContact).not.toHaveBeenCalled();
    });

    it('sends nothing after a wrong password', async () => {
      const { service, auth, supabase, repository } = setup();
      auth.assertPassword.mockRejectedValue(
        new BusinessRuleError(ErrorCode.CURRENT_PASSWORD_INCORRECT, 'x'),
      );
      await expect(
        service.requestContactChange(user, 'tok', phone),
      ).rejects.toMatchObject({ code: ErrorCode.CURRENT_PASSWORD_INCORRECT });
      expect(repository.contactTaken).not.toHaveBeenCalled();
      expect(supabase.updateOwnUser).not.toHaveBeenCalled();
    });

    it('refuses the contact already in use here or by someone else', async () => {
      const { service, repository } = setup();
      await expect(
        service.requestContactChange(user, 'tok', {
          ...phone,
          value: '+84912345678',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.CONTACT_UNCHANGED });
      repository.contactTaken.mockResolvedValue(true);
      await expect(
        service.requestContactChange(user, 'tok', phone),
      ).rejects.toMatchObject({ code: ErrorCode.USER_ALREADY_EXISTS });
    });

    it.each([
      ['phone_provider_disabled', ErrorCode.CONTACT_CODE_NOT_SENT, 503],
      ['unreachable', ErrorCode.CONTACT_CODE_NOT_SENT, 503],
      ['over_email_send_rate_limit', ErrorCode.RATE_LIMIT_EXCEEDED, 429],
      ['phone_exists', ErrorCode.USER_ALREADY_EXISTS, 409],
    ])('maps provider error %s', async (error, expected, status) => {
      const { service, supabase } = setup();
      supabase.updateOwnUser.mockResolvedValue({ error });
      const failure = await service
        .requestContactChange(user, 'tok', phone)
        .catch((e: BusinessRuleError) => e);
      expect(failure).toMatchObject({ code: expected });
      expect((failure as BusinessRuleError).getStatus()).toBe(status);
    });

    it('does not call an auto-confirmed contact verified', async () => {
      const { service, supabase, repository } = setup();
      supabase.updateOwnUser.mockResolvedValue({
        error: null,
        user: { phone: '84987654321' },
      });
      await expect(
        service.requestContactChange(user, 'tok', phone),
      ).resolves.toMatchObject({ status: 'changed' });
      expect(repository.saveContact).toHaveBeenCalledWith('u1', {
        phoneNumber: NEW_PHONE,
        phoneVerifiedAt: null,
      });
    });

    it('saves the verified contact and ends the extra session', async () => {
      const { service, verifyOtp, repository, auth, supabase } = setup();
      await expect(
        service.confirmContactChange(user, 'tok', code),
      ).resolves.toEqual({ status: 'changed' });
      expect(verifyOtp).toHaveBeenCalledWith({
        phone: NEW_PHONE,
        token: '123456',
        type: 'phone_change',
      });
      expect(repository.saveContact).toHaveBeenCalledWith('u1', {
        phoneNumber: NEW_PHONE,
        phoneVerifiedAt: expect.any(Date),
      });
      expect(auth.closeSession).toHaveBeenCalledWith('extra');
      expect(supabase.invalidateToken).toHaveBeenCalledWith('tok');
    });

    it.each([
      [{ status: 403 }, ErrorCode.CONTACT_CODE_INVALID],
      [{ status: 500 }, ErrorCode.DEPENDENCY_UNAVAILABLE],
      [{ status: 0 }, ErrorCode.DEPENDENCY_UNAVAILABLE],
    ])('maps a refused code %j', async (error, expected) => {
      const { service, verifyOtp, repository } = setup();
      verifyOtp.mockResolvedValue({ data: {}, error });
      await expect(
        service.confirmContactChange(user, 'tok', code),
      ).rejects.toMatchObject({ code: expected });
      expect(repository.saveContact).not.toHaveBeenCalled();
    });

    it('never saves a code that belonged to another account', async () => {
      const { service, verifyOtp, repository } = setup();
      verifyOtp.mockResolvedValue({
        data: { user: { id: 'u2' }, session: { access_token: 'extra' } },
        error: null,
      });
      await expect(
        service.confirmContactChange(user, 'tok', code),
      ).rejects.toMatchObject({ code: ErrorCode.CONTACT_CODE_INVALID });
      expect(repository.saveContact).not.toHaveBeenCalled();
    });

    it('asks for the current address code when the provider wants both', async () => {
      const { service, verifyOtp, repository } = setup();
      const dto = {
        channel: 'email' as const,
        value: 'new@safenet.vn',
        code: '123456',
        sentToCurrent: false,
      };
      verifyOtp.mockResolvedValueOnce({
        data: { user: null, session: null },
        error: null,
      });
      await expect(
        service.confirmContactChange(user, 'tok', dto),
      ).resolves.toEqual({ status: 'current_code_required' });
      expect(repository.saveContact).not.toHaveBeenCalled();

      await service.confirmContactChange(user, 'tok', {
        ...dto,
        code: '654321',
        sentToCurrent: true,
      });
      expect(verifyOtp).toHaveBeenLastCalledWith({
        email: user.email,
        token: '654321',
        type: 'email_change',
      });
      expect(repository.saveContact).toHaveBeenCalledWith('u1', {
        email: 'new@safenet.vn',
        emailVerifiedAt: expect.any(Date),
      });
    });
  });

  describe('deletion', () => {
    const now = new Date('2026-12-12T03:00:00.000Z');

    it('locks for 30 days and signs out everywhere', async () => {
      const { service, repository, sessions } = setup();
      const deletionDueAt = new Date('2027-01-11T03:00:00.000Z');
      await expect(
        service.requestDeletion(user, { password, reason: 'privacy' }, now),
      ).resolves.toEqual({ deletionDueAt });
      expect(repository.requestDeletion).toHaveBeenCalledWith(
        'u1',
        now,
        deletionDueAt,
        'privacy',
      );
      expect(sessions.signOutEverywhere).toHaveBeenCalledWith('u1');
    });

    it.each([
      ['owner', ErrorCode.ACCOUNT_OWNS_FAMILY],
      ['child', ErrorCode.CHILD_CANNOT_LEAVE_FAMILY],
      ['sos_active', ErrorCode.ACCOUNT_HAS_ACTIVE_SOS],
    ])('refuses the %s and keeps them signed in', async (outcome, code) => {
      const { service, repository, sessions } = setup();
      repository.requestDeletion.mockResolvedValue(outcome);
      await expect(
        service.requestDeletion(user, { password }, now),
      ).rejects.toMatchObject({ code });
      expect(sessions.signOutEverywhere).not.toHaveBeenCalled();
    });
  });

  it('names the sections an export had to shorten', async () => {
    const { service, repository } = setup();
    repository.exportData.mockResolvedValue({
      profile: {},
      locations: Array(EXPORT_LOCATION_LIMIT).fill(0),
      messages: [1],
    });
    await expect(service.exportData('u1')).resolves.toMatchObject({
      truncated: ['locations'],
    });
  });
});
