import { PrismaService } from '../../infrastructure/database/prisma.service';
import { NotificationsRepository } from './notifications.repository';
describe('manual reminder resend delivery', () => {
  const setup = () => {
    const log = {
      id: 'log',
      status: 'due',
      scheduledAt: new Date(),
      memberId: 'member',
      reminder: {
        id: 'reminder',
        familyId: 'family',
        isActive: true,
        creatorUserId: 'creator',
        title: 'Medicine',
        family: { status: 'active' },
        targets: [{ memberId: 'member' }],
      },
      member: {
        familyId: 'family',
        status: 'accepted',
        userId: 'elder',
        profile: {
          UserSetting: { pushNotificationsEnabled: true },
          Device: [{ id: 'phone' }],
        },
      },
    };
    const tx = {
      $queryRaw: jest.fn(),
      reminderResend: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'request',
          logId: 'log',
          requestedByUserId: 'caregiver',
        }),
      },
      reminderLog: { findUnique: jest.fn().mockResolvedValue(log) },
      notification: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'notification' }),
      },
      notificationDelivery: { createMany: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((f: (t: typeof tx) => unknown) => f(tx)),
    };
    return {
      tx,
      log,
      repo: new NotificationsRepository(prisma as unknown as PrismaService),
    };
  };
  it('creates one independently deduplicated notification and delivers to the actual recipient', async () => {
    const { tx, repo } = setup();
    expect(await repo.createFromReminderLog('log', 'request')).toHaveLength(1);
    expect(tx.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          related_table: 'reminder_resend',
          related_id: 'request',
          recipient_user_id: 'elder',
          sender_user_id: 'caregiver',
          metadata: expect.objectContaining({ reminderLogId: 'log' }),
        }),
      }),
    );
    tx.notification.findUnique.mockResolvedValueOnce({ id: 'notification' });
    expect(await repo.createFromReminderLog('log', 'request')).toEqual([]);
    expect(tx.notification.create).toHaveBeenCalledTimes(1);
  });
  it.each(['completed', 'missed'])(
    'does not resend a %s occurrence',
    async (status) => {
      const { tx, repo, log } = setup();
      tx.reminderLog.findUnique.mockResolvedValueOnce({ ...log, status });
      expect(await repo.createFromReminderLog('log', 'request')).toEqual([]);
      expect(tx.notification.create).not.toHaveBeenCalled();
    },
  );
  it('drops expired requests without resetting the confirmation window', async () => {
    const { tx, repo, log } = setup();
    tx.reminderLog.findUnique.mockResolvedValueOnce({
      ...log,
      scheduledAt: new Date(Date.now() - 61 * 60_000),
    });
    expect(await repo.createFromReminderLog('log', 'request')).toEqual([]);
  });
});
