import { ErrorCode } from '../../common/constants/error-codes';
import { SingleDeviceService } from './single-device.service';

const SESSION = '11111111-1111-4111-8111-111111111111';
const CHALLENGE = '22222222-2222-4222-8222-222222222222';
const token = `x.${Buffer.from(JSON.stringify({ session_id: SESSION })).toString('base64url')}.y`;
const device = {
  installationId: '33333333-3333-4333-8333-333333333333',
  name: 'Pixel 9',
  platform: 'android' as const,
};
const now = new Date('2026-12-24T03:00:00Z');

function setup(enabled = true) {
  const repository = {
    open: jest.fn().mockResolvedValue({ outcome: 'code_required' }),
    openUnenforced: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
    sosInProgress: jest.fn().mockResolvedValue(false),
    createChallenge: jest
      .fn()
      .mockResolvedValue({ outcome: 'created', id: CHALLENGE, code: '012345' }),
    discardChallenge: jest.fn().mockResolvedValue(undefined),
  };
  const emails = {
    recipientEmail: jest.fn().mockResolvedValue('hiep@example.com'),
    sendCode: jest.fn().mockResolvedValue(undefined),
  };
  const notices = {
    signOutOthers: jest.fn().mockResolvedValue(undefined),
    announce: jest.fn().mockResolvedValue(undefined),
  };
  const service = new SingleDeviceService(
    repository as never,
    emails as never,
    notices as never,
    { get: () => enabled } as never,
  );
  return { repository, emails, notices, service };
}

describe('SingleDeviceService', () => {
  it('changes nothing about signing in while it is off', async () => {
    const { service, repository, notices } = setup(false);
    await expect(service.signIn('u1', token, {}, now)).resolves.toEqual({
      status: 'signed_in',
    });
    await service.signedOut('u1', SESSION);
    await service.assertNoSos('u1');
    expect(repository.open).not.toHaveBeenCalled();
    expect(repository.close).not.toHaveBeenCalled();
    expect(notices.signOutOthers).not.toHaveBeenCalled();
  });

  it('mails a code instead of signing in while another device holds the account', async () => {
    const { service, emails, notices } = setup();
    await expect(service.signIn('u1', token, { device }, now)).resolves.toEqual(
      {
        status: 'code_required',
        challengeId: CHALLENGE,
        email: 'hi•••@example.com',
        resendAfterSeconds: 60,
        expiresInSeconds: 600,
      },
    );
    expect(emails.sendCode).toHaveBeenCalledWith(
      'u1',
      '012345',
      'Pixel 9',
      now,
    );
    // Managers and the old device hear nothing before the sign-in succeeds.
    expect(notices.announce).not.toHaveBeenCalled();
    expect(notices.signOutOthers).not.toHaveBeenCalled();
  });

  it('does not mail again within a minute', async () => {
    const { service, repository, emails } = setup();
    repository.createChallenge.mockResolvedValue({
      outcome: 'waiting',
      id: CHALLENGE,
      createdAt: new Date(now.getTime() - 20_000),
      expiresAt: new Date(now.getTime() + 580_000),
    });
    await expect(
      service.signIn('u1', token, { device }, now),
    ).resolves.toMatchObject({ resendAfterSeconds: 40, expiresInSeconds: 580 });
    expect(emails.sendCode).not.toHaveBeenCalled();
  });

  it('forgets a code the mail server did not take', async () => {
    const { service, repository, emails } = setup();
    emails.sendCode.mockRejectedValue(new Error('SMTP down'));
    await expect(
      service.signIn('u1', token, { device }, now),
    ).rejects.toMatchObject({ code: ErrorCode.LOGIN_CODE_NOT_SENT });
    expect(repository.discardChallenge).toHaveBeenCalledWith(CHALLENGE);
  });

  it('asks an app version without the code screen to update', async () => {
    const { service, repository } = setup();
    await expect(service.signIn('u1', token, {}, now)).rejects.toMatchObject({
      code: ErrorCode.APP_UPDATE_REQUIRED,
    });
    expect(repository.createChallenge).not.toHaveBeenCalled();
  });

  it.each([
    [
      { outcome: 'code_wrong', attemptsLeft: 3 },
      { code: ErrorCode.LOGIN_CODE_INVALID, details: { attemptsLeft: 3 } },
    ],
    [{ outcome: 'code_expired' }, { code: ErrorCode.LOGIN_CODE_EXPIRED }],
  ])('refuses %o', async (result, error) => {
    const { service, repository, notices } = setup();
    repository.open.mockResolvedValue(result);
    await expect(
      service.signIn(
        'u1',
        token,
        { device, verification: { challengeId: CHALLENGE, code: '000000' } },
        now,
      ),
    ).rejects.toMatchObject(error);
    expect(notices.signOutOthers).not.toHaveBeenCalled();
  });

  it('limits the codes of one account', async () => {
    const { service, repository } = setup();
    repository.createChallenge.mockResolvedValue({ outcome: 'limit' });
    await expect(
      service.signIn('u1', token, { device }, now),
    ).rejects.toMatchObject({ code: ErrorCode.LOGIN_CODE_LIMIT });
  });

  it('waits for the SOS of the other device', async () => {
    const { service, repository, emails } = setup();
    repository.open.mockResolvedValue({ outcome: 'sos_active' });
    await expect(service.signIn('u1', token, { device }, now)).resolves.toEqual(
      { status: 'sos_active' },
    );
    expect(emails.sendCode).not.toHaveBeenCalled();
    repository.sosInProgress.mockResolvedValue(true);
    await expect(service.assertNoSos('u1')).rejects.toMatchObject({
      code: ErrorCode.LOGIN_BLOCKED_BY_SOS,
    });
  });

  it('signs the other device out, then announces the change', async () => {
    const { service, repository, notices } = setup();
    const replaced = { deviceName: 'Galaxy A15' };
    repository.open.mockResolvedValue({
      outcome: 'opened',
      deviceChanged: true,
      replaced,
    });
    await expect(service.signIn('u1', token, { device }, now)).resolves.toEqual(
      { status: 'signed_in' },
    );
    expect(notices.signOutOthers).toHaveBeenCalledWith(
      { id: 'u1', sessionId: SESSION },
      { deviceName: 'Pixel 9', at: now },
    );
    expect(notices.announce).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', sessionId: SESSION, replaced }),
    );
  });

  it('says nothing when the same device signs in again', async () => {
    const { service, repository, notices } = setup();
    repository.open.mockResolvedValue({
      outcome: 'opened',
      deviceChanged: false,
      replaced: null,
    });
    await service.signIn('u1', token, { device }, now);
    expect(notices.signOutOthers).toHaveBeenCalledWith(
      { id: 'u1', sessionId: SESSION },
      null,
    );
    expect(notices.announce).not.toHaveBeenCalled();
  });
});
