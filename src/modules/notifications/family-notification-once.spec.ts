import type { PrismaService } from '../../infrastructure/database/prisma.service';
import { NotificationsRepository } from './notifications.repository';

describe('createFamilyNotifications with onceBy', () => {
  it('a retry tells only whoever was not told yet', async () => {
    const stored: Array<{ recipient_user_id: string }> = [
      { recipient_user_id: 'dad' },
    ];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      notification: {
        findMany: jest.fn().mockResolvedValue(stored),
        create: jest.fn(({ data }: { data: object }) =>
          Promise.resolve({ id: 'n', ...data }),
        ),
      },
      notificationDelivery: { createMany: jest.fn() },
      profile: {
        findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(
            where.id.in.map((id) => ({ id, UserSetting: null, Device: [] })),
          ),
        ),
      },
    };
    const repository = new NotificationsRepository({
      $transaction: (work: (client: unknown) => Promise<unknown>) => work(tx),
    } as unknown as PrismaService);

    const created = await repository.createFamilyNotifications({
      familyId: 'f',
      senderUserId: null,
      recipientUserIds: ['dad', 'mom'],
      type: 'reminder_missed',
      title: 't',
      message: 'm',
      metadata: { reminderLogId: 'log-1' },
      onceBy: 'reminderLogId',
    });

    expect(created.map((row) => row.recipientUserId)).toEqual(['mom']);
    // The lock comes first, so two workers cannot both find nobody told.
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.notification.findMany.mock.invocationCallOrder[0],
    );
    expect(tx.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          notification_type: 'reminder_missed',
          metadata: { path: ['reminderLogId'], equals: 'log-1' },
        }),
      }),
    );
  });
});
