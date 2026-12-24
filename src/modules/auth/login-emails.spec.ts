import { LoginEmailsService } from './login-emails.service';
import { deviceChangedEmail, loginCodeEmail, maskEmail } from './login-emails';

const now = new Date('2026-12-24T18:05:00Z');

describe('sign-in e-mails', () => {
  it('escapes the device name and shows Vietnam time', () => {
    const mail = loginCodeEmail('vi', {
      code: '012345',
      device: '<a href="x">Pixel</a>',
      at: now,
    });
    expect(mail.html).not.toContain('<a href');
    expect(mail.html).toContain('&lt;a href=&quot;x&quot;&gt;');
    expect(mail.text).toContain('012345');
    expect(mail.text).toContain('01:05 25/12/2026');
    expect(mail.subject).not.toContain('012345');
  });

  it('writes in the language of the account', () => {
    const payload = { newDevice: null, oldDevice: null, at: now.toISOString() };
    expect(deviceChangedEmail('en', payload).text).toContain('Another device');
    expect(deviceChangedEmail(null, payload).text).toContain('Thiết bị cũ');
  });

  it.each([
    ['hiep@example.com', 'hi•••@example.com'],
    ['ab@x.vn', 'a•••@x.vn'],
  ])('masks %s', (email, masked) => expect(maskEmail(email)).toBe(masked));
});

describe('LoginEmailsService', () => {
  function setup(row: object = {}, sent = 0) {
    const repository = {
      recipient: jest
        .fn()
        .mockResolvedValue({ email: 'hiep@example.com', language: 'vi' }),
      recordCode: jest.fn().mockResolvedValue(undefined),
      sentSince: jest.fn().mockResolvedValue(sent),
      claimDue: jest.fn().mockResolvedValue([
        {
          id: 'm1',
          userId: 'u1',
          attempts: 1,
          payload: { newDevice: 'B', oldDevice: 'A', at: now.toISOString() },
          ...row,
        },
      ]),
      finish: jest.fn().mockResolvedValue(undefined),
      prune: jest.fn().mockResolvedValue(undefined),
    };
    const mail = {
      available: true,
      send: jest.fn().mockResolvedValue(undefined),
    };
    const service = new LoginEmailsService(
      repository as never,
      mail as never,
      { get: () => 500 } as never,
    );
    return { repository, mail, service };
  }

  it('sends a stored notice once', async () => {
    const { service, repository, mail } = setup();
    await service.sendDue(now);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(repository.finish).toHaveBeenCalledWith('m1', { sentAt: now });
  });

  it('retries later, and gives up after the last attempt', async () => {
    const first = setup();
    first.mail.send.mockRejectedValue(new Error('down'));
    await first.service.sendDue(now);
    expect(first.repository.finish).toHaveBeenCalledWith('m1', {
      retryAt: new Date(now.getTime() + 5 * 60_000),
    });
    const last = setup({ attempts: 6 });
    last.mail.send.mockRejectedValue(new Error('down'));
    await last.service.sendDue(now);
    expect(last.repository.finish).toHaveBeenCalledWith('m1', 'failed');
  });

  it('keeps the rest of the daily quota for codes', async () => {
    const { service, repository, mail } = setup({}, 400);
    await service.sendDue(now);
    expect(repository.claimDue).not.toHaveBeenCalled();
    await service.sendCode('u1', '012345', 'Pixel 9', now);
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('counts a sent code but does not fail on the bookkeeping', async () => {
    const { service, repository } = setup();
    repository.recordCode.mockRejectedValue(new Error('db'));
    await expect(
      service.sendCode('u1', '012345', null, now),
    ).resolves.toBeUndefined();
  });
});
