import { ErrorCode } from '../../common/constants/error-codes';
import { NotificationsService } from '../notifications/notifications.service';
import { SimBalanceAiService } from './sim-balance-ai.service';
import { SimBalanceRepository } from './sim-balance.repository';
import { SimBalanceService } from './sim-balance.service';

const USER = '11111111-1111-4111-8111-111111111111';
const checkedOn = new Date('2026-12-04T00:00:00.000Z');

function setup(failedStreak = false) {
  const repository = {
    ownsActiveDevice: jest.fn().mockResolvedValue(true),
    recordCheck: jest.fn((_userId: string, input: any) =>
      Promise.resolve({
        outcome: 'recorded',
        failedStreak,
        check: {
          id: 'check-1',
          checkedOn: input.checkedOn,
          status: input.status,
          balanceVnd: input.balanceVnd,
          source: input.source,
        },
      }),
    ),
  };
  const ai = { extract: jest.fn().mockResolvedValue(null) };
  const notifications = {
    processSimBalanceCheck: jest.fn().mockResolvedValue([]),
  };
  return {
    repository,
    ai,
    notifications,
    service: new SimBalanceService(
      repository as unknown as SimBalanceRepository,
      ai as unknown as SimBalanceAiService,
      notifications as unknown as NotificationsService,
    ),
  };
}

describe('SimBalanceService', () => {
  it('checks the device before forwarding an unreadable response', async () => {
    const { repository, ai, service } = setup();
    repository.ownsActiveDevice.mockResolvedValue(false);
    await expect(
      service.report(USER, {
        checkedOn,
        deviceId: crypto.randomUUID(),
        ussdText: 'unknown',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DEVICE_NOT_FOUND });
    expect(ai.extract).not.toHaveBeenCalled();
    expect(repository.recordCheck).not.toHaveBeenCalled();
  });
  it('stores a healthy balance read on the phone without alerting', async () => {
    const { notifications, service } = setup();
    await expect(
      service.report(USER, { checkedOn, balanceVnd: 25000 }),
    ).resolves.toMatchObject({
      checkedOn: '2026-12-04',
      status: 'ok',
      balanceVnd: 25000,
      source: 'regex',
      alerted: false,
    });
    expect(notifications.processSimBalanceCheck).not.toHaveBeenCalled();
  });

  it('alerts the managers below 10.000 đ', async () => {
    const { notifications, service } = setup();
    await expect(
      service.report(USER, { checkedOn, balanceVnd: 9999 }),
    ).resolves.toMatchObject({ status: 'low', alerted: true });
    expect(notifications.processSimBalanceCheck).toHaveBeenCalledWith(
      'check-1',
    );
  });

  it('reads the USSD reply itself before asking the AI', async () => {
    const { ai, service } = setup();
    await expect(
      service.report(USER, { checkedOn, ussdText: 'TKC 12.000d HSD 01/01/27' }),
    ).resolves.toMatchObject({
      balanceVnd: 12000,
      source: 'regex',
      expiresAt: '2027-01-01',
    });
    expect(ai.extract).not.toHaveBeenCalled();
  });

  it('falls back to the AI for a reply the patterns cannot read', async () => {
    const { ai, service } = setup();
    ai.extract.mockResolvedValue({ balanceVnd: 4000, expiresAt: null });
    await expect(
      service.report(USER, { checkedOn, ussdText: 'con bon nghin dong' }),
    ).resolves.toMatchObject({ status: 'low', source: 'ai', alerted: true });
  });

  it('alerts on a failed morning only when the previous one failed too', async () => {
    const first = setup(false);
    await expect(
      first.service.report(USER, { checkedOn, ussdText: '???' }),
    ).resolves.toMatchObject({ status: 'failed', alerted: false });
    expect(first.notifications.processSimBalanceCheck).not.toHaveBeenCalled();

    const second = setup(true);
    await expect(
      second.service.report(USER, { checkedOn }),
    ).resolves.toMatchObject({ status: 'failed', alerted: true });
  });

  it('keeps only the digit-masked shape of an unreadable reply', async () => {
    const { repository, service } = setup();
    await service.report(USER, { checkedOn, ussdText: 'Ban con 9 ngay' });
    expect(repository.recordCheck.mock.calls[0][1]).toMatchObject({
      status: 'failed',
      ussdShape: 'Ban con # ngay',
    });

    await service.report(USER, { checkedOn, ussdText: 'TKC 12.000d' });
    expect(repository.recordCheck.mock.calls[1][1].ussdShape).toBeNull();

    await service.report(USER, { checkedOn });
    expect(repository.recordCheck.mock.calls[2][1].ussdShape).toBeNull();
  });

  it('keeps the check when the alert fails and hides a foreign device', async () => {
    const { notifications, repository, service } = setup();
    notifications.processSimBalanceCheck.mockRejectedValue(new Error('down'));
    await expect(
      service.report(USER, { checkedOn, balanceVnd: 100 }),
    ).resolves.toMatchObject({ status: 'low' });
    repository.recordCheck.mockResolvedValue({
      outcome: 'invalid_device',
    } as any);
    await expect(
      service.report(USER, { checkedOn, deviceId: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: ErrorCode.DEVICE_NOT_FOUND });
  });
});
