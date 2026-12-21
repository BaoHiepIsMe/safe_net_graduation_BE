import { nextAttemptAt, staleReason } from './delivery-retry';
import { NotificationRetrySchedulerService } from './notification-retry-scheduler.service';
import { NotificationsService } from './notifications.service';

const NOW = new Date('2026-12-07T02:00:00.000Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);

describe('nextAttemptAt', () => {
  it('retries at once, then backs off 30 s, 2 min, 10 min, 30 min', () => {
    expect(nextAttemptAt(1, NOW)).toEqual(NOW);
    expect(nextAttemptAt(2, NOW)).toEqual(later(30_000));
    expect(nextAttemptAt(3, NOW)).toEqual(later(120_000));
    expect(nextAttemptAt(4, NOW)).toEqual(later(600_000));
    expect(nextAttemptAt(5, NOW)).toEqual(later(1_800_000));
  });

  it('gives up after six attempts', () => {
    expect(nextAttemptAt(6, NOW)).toBeNull();
    expect(nextAttemptAt(9, NOW)).toBeNull();
  });
});

describe('staleReason', () => {
  const base = {
    recipient_user_id: 'manager',
    notification_type: 'geofence_enter',
    related_table: 'geofence_event',
    related_id: 'g1',
    is_read: false,
    received_at: null as Date | null,
    created_at: later(-60_000),
    metadata: {},
  };
  const db = (rows: {
    revoked?: boolean;
    sos?: unknown;
    fall?: unknown;
    message?: unknown;
    call?: unknown;
  }): any => ({
    sosEvent: { findUnique: jest.fn().mockResolvedValue(rows.sos ?? null) },
    sosRecipient: {
      findFirst: jest.fn().mockResolvedValue(rows.revoked ? null : { id: 'r' }),
    },
    fallEvent: {
      findFirst: jest.fn().mockResolvedValue(
        rows.fall
          ? {
              family_id: 'f',
              member_id: 'm',
              FamilyMember: { userId: 'elder' },
            }
          : null,
      ),
    },
    familyMember: {
      findMany: jest
        .fn()
        .mockResolvedValue(rows.revoked ? [] : [{ userId: 'manager' }]),
    },
    message: { findUnique: jest.fn().mockResolvedValue(rows.message ?? null) },
    callLog: { findUnique: jest.fn().mockResolvedValue(rows.call ?? null) },
  });

  it('keeps a fresh, unseen push', async () => {
    await expect(staleReason(db({}), base, NOW)).resolves.toBeNull();
  });

  it('drops a push already read or received', async () => {
    await expect(
      staleReason(db({}), { ...base, is_read: true }, NOW),
    ).resolves.toBe('seen');
    await expect(
      staleReason(db({}), { ...base, received_at: NOW }, NOW),
    ).resolves.toBe('seen');
  });

  it('drops a push older than a day', async () => {
    await expect(
      staleReason(db({}), { ...base, created_at: later(-25 * 3600_000) }, NOW),
    ).resolves.toBe('expired');
  });

  it('drops an SOS or fall alert once it is closed', async () => {
    const sos = { ...base, related_table: 'sos_event', related_id: 's1' };
    await expect(
      staleReason(db({ sos: { status: 'active' } }), sos, NOW),
    ).resolves.toBeNull();
    await expect(
      staleReason(db({ sos: { status: 'resolved' } }), sos, NOW),
    ).resolves.toBe('source_closed');

    const fall = { ...base, related_table: 'fall_event', related_id: 'f1' };
    await expect(
      staleReason(db({ fall: { status: 'detected' } }), fall, NOW),
    ).resolves.toBeNull();
    await expect(staleReason(db({ fall: null }), fall, NOW)).resolves.toBe(
      'source_closed',
    );
  });

  it('rechecks SOS membership and care scope before a delayed push', async () => {
    const removed = db({
      revoked: true,
      sos: { status: 'active', actorUserId: 'sender' },
      fall: { status: 'detected' },
    });
    for (const source of ['sos_event', 'fall_event']) {
      expect(
        await staleReason(removed, { ...base, related_table: source }, NOW),
      ).toBe('access_revoked');
    }
    expect(removed.fallEvent.findFirst.mock.calls[0][0].where.status).toBe(
      'detected',
    );
  });

  it('drops an unsent message and a call no longer ringing', async () => {
    const message = { ...base, related_table: 'message', related_id: 'm1' };
    await expect(
      staleReason(db({ message: { deletedAt: NOW } }), message, NOW),
    ).resolves.toBe('source_closed');

    const call = {
      ...base,
      notification_type: 'call_incoming',
      related_table: 'call_log',
      related_id: 'c1',
    };
    await expect(
      staleReason(
        db({ call: { status: 'ringing', expiresAt: later(10_000) } }),
        call,
        NOW,
      ),
    ).resolves.toBeNull();
    await expect(
      staleReason(
        db({ call: { status: 'ringing', expiresAt: later(-1) } }),
        call,
        NOW,
      ),
    ).resolves.toBe('source_closed');
    await expect(
      staleReason(
        db({ call: { status: 'accepted', expiresAt: later(10_000) } }),
        call,
        NOW,
      ),
    ).resolves.toBe('source_closed');
  });
});

describe('NotificationsService.retryDueDeliveries', () => {
  const delivery = (id: string) => ({
    id,
    attemptCount: 2,
    device: { id: 'd1', fcmToken: 'token', isActive: true },
    notification: {
      id: `n-${id}`,
      title: 'SOS',
      message: 'Cần giúp',
      notification_type: 'sos_alert',
      metadata: {},
      related_table: 'sos_event',
      related_id: 's1',
      is_read: false,
      received_at: null,
      created_at: NOW,
      profiles_notifications_recipient_user_idToprofiles: {
        UserSetting: { pushNotificationsEnabled: true },
      },
    },
  });

  function setup(stale: Record<string, string | null>) {
    const repository: any = {
      claimDueDeliveries: jest.fn().mockResolvedValue(Object.keys(stale)),
      findRetryDelivery: jest.fn((id: string) =>
        Promise.resolve(id === 'gone' ? null : delivery(id)),
      ),
      deliveryStaleReason: jest.fn((n: { id: string }) =>
        Promise.resolve(stale[n.id.slice(2)] ?? null),
      ),
      markDeliveryStale: jest.fn().mockResolvedValue({ count: 1 }),
      recordDeliveryAttempt: jest.fn().mockResolvedValue({ count: 1 }),
      renewDeliveryLease: jest.fn().mockResolvedValue(true),
    };
    const firebase: any = {
      sendPushNotification: jest.fn().mockResolvedValue({ status: 'success' }),
    };
    const service = new NotificationsService(repository, firebase, {} as any);
    return { repository, firebase, service };
  }

  it('sends the due ones and drops the stale ones without sending', async () => {
    const { repository, firebase, service } = setup({
      a: null,
      b: 'source_closed',
      gone: null,
    });

    await expect(service.retryDueDeliveries(NOW, 50)).resolves.toBe(3);

    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
    expect(firebase.sendPushNotification.mock.calls[0][0].collapseKey).toBe(
      'n-a',
    );
    expect(repository.recordDeliveryAttempt).toHaveBeenCalledWith(
      'a',
      {
        status: 'sent',
        errorCategory: undefined,
        nextAttemptAt: undefined,
      },
      expect.any(String),
      false,
    );
    expect(repository.markDeliveryStale).toHaveBeenCalledWith(
      'b',
      'source_closed',
      expect.any(String),
    );
  });

  it('a failed retry waits for the next backoff step', async () => {
    const { repository, firebase, service } = setup({ a: null });
    firebase.sendPushNotification.mockResolvedValue({
      status: 'failure',
      errorCategory: 'transient',
      retryable: true,
      invalidToken: false,
    });

    await service.retryDueDeliveries(NOW, 50);

    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
    const [, result] = repository.recordDeliveryAttempt.mock.calls[0];
    expect(result.status).toBe('pending');
    // Third attempt failed: two minutes until the fourth.
    const wait = result.nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(115_000);
    expect(wait).toBeLessThanOrEqual(120_000);
  });
});

describe('NotificationRetrySchedulerService', () => {
  it('keeps sweeping while batches are full, bounded', async () => {
    const notifications = {
      retryDueDeliveries: jest.fn().mockResolvedValue(50),
    };
    const scheduler = new NotificationRetrySchedulerService(
      notifications as unknown as NotificationsService,
    );
    await scheduler.runDue(NOW);
    expect(notifications.retryDueDeliveries).toHaveBeenCalledTimes(5);
  });

  it('a failed sweep is logged, not thrown', async () => {
    const notifications = {
      retryDueDeliveries: jest.fn().mockRejectedValue(new Error('down')),
    };
    const scheduler = new NotificationRetrySchedulerService(
      notifications as unknown as NotificationsService,
    );
    await expect(scheduler.runDue(NOW)).resolves.toBeUndefined();
  });
});
