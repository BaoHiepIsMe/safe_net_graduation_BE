import { NotificationsService } from './notifications.service';
import { NotificationsRepository } from './notifications.repository';

it('one owned lease excludes an inline sender from a concurrent retry sweep', async () => {
  let lease: string | null = null;
  let release!: (result: any) => void;
  let started!: () => void;
  const signal = new Promise<void>((r) => (started = r));
  const delivery: any = {
    id: 'd',
    attemptCount: 0,
    device: { id: 'device', fcmToken: 'test-token', isActive: true },
    notification: {
      id: 'n',
      title: 'Reminder',
      message: 'Due',
      notification_type: 'reminder',
      metadata: {},
      profiles_notifications_recipient_user_idToprofiles: { UserSetting: null },
    },
  };
  const repository: any = {
    claimInitialDeliveries: jest.fn((_id: string, token: string) => {
      if (lease) return Promise.resolve([]);
      lease = token;
      return Promise.resolve([delivery]);
    }),
    renewDeliveryLease: jest.fn((_id: string, token: string) =>
      Promise.resolve(lease === token),
    ),
    claimDueDeliveries: jest.fn(() => Promise.resolve(lease ? [] : ['d'])),
    recordDeliveryAttempt: jest.fn(
      (_id: string, _result: any, token: string) => {
        if (lease !== token) return Promise.resolve({ count: 0 });
        lease = null;
        return Promise.resolve({ count: 1 });
      },
    ),
  };
  const firebase: any = {
    sendPushNotification: jest.fn(() => {
      started();
      return new Promise((r) => (release = r));
    }),
  };
  const service: any = new NotificationsService(
    repository,
    firebase,
    {} as any,
  );
  const initial = service.deliverNotification('n');
  await signal;
  await service.retryDueDeliveries(new Date(Date.now() + 180000), 50);
  expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
  expect(repository.renewDeliveryLease).toHaveBeenCalledWith('d', lease);
  release({ status: 'success' });
  await initial;
  expect(repository.recordDeliveryAttempt).toHaveBeenCalledWith(
    'd',
    expect.objectContaining({ status: 'sent' }),
    expect.any(String),
    false,
  );
});

it('a worker cannot record a result or renew a lease after ownership is lost', async () => {
  const updateMany = jest.fn().mockResolvedValue({ count: 0 });
  const repo = new NotificationsRepository({
    notificationDelivery: { updateMany },
  } as any);
  expect(await repo.renewDeliveryLease('delivery', 'old-token')).toBe(false);
  await expect(
    repo.recordDeliveryAttempt('delivery', { status: 'sent' }, 'old-token'),
  ).resolves.toEqual({ count: 0 });
  for (const [query] of updateMany.mock.calls) {
    expect(query.where).toMatchObject({
      id: 'delivery',
      status: 'pending',
      leaseToken: 'old-token',
      leaseUntil: { gt: expect.any(Date) },
    });
  }
});
