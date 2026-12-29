import { NotificationsService } from '../notifications/notifications.service';
import { ReminderEventsService } from './reminder-events.service';
import { ReminderSchedulerService } from './reminder-scheduler.service';
import { RemindersRepository } from './reminders.repository';

const REMINDER = '11111111-1111-4111-8111-111111111111';
const LOG = '22222222-2222-4222-8222-222222222222';
const now = new Date('2030-01-01T08:05:00Z');

describe('ReminderSchedulerService', () => {
  const setup = () => {
    const repository = {
      pendingResends: jest.fn().mockResolvedValue([]),
      markResendProcessed: jest.fn(),
      listDue: jest.fn().mockResolvedValue([]),
      claimOccurrence: jest
        .fn()
        .mockResolvedValue({ outcome: 'due', dueLogIds: [LOG] }),
      listPendingNotificationLogs: jest.fn().mockResolvedValue([]),
      markNotificationProcessed: jest.fn().mockResolvedValue({ count: 1 }),
      markUnconfirmedMissed: jest.fn().mockResolvedValue([]),
      listPendingMissedNotices: jest.fn().mockResolvedValue([]),
      findLogsForBroadcast: jest.fn().mockResolvedValue([]),
      managerUserIds: jest.fn().mockResolvedValue([]),
      kinshipWords: jest.fn().mockResolvedValue(new Map()),
    };
    const events = { emitLogsUpdated: jest.fn().mockResolvedValue(undefined) };
    const notifications = {
      processReminderResend: jest.fn().mockResolvedValue([]),
      processReminderLog: jest.fn().mockResolvedValue([]),
      notifyFamilyEvent: jest.fn().mockResolvedValue([]),
    };
    return {
      repository,
      notifications,
      events,
      service: new ReminderSchedulerService(
        repository as unknown as RemindersRepository,
        notifications as unknown as NotificationsService,
        events as unknown as ReminderEventsService,
      ),
    };
  };

  it('persists due occurrence before processing its notification', async () => {
    const { repository, notifications, events, service } = setup();
    repository.listDue.mockResolvedValue([
      { id: REMINDER, nextOccurrenceAt: new Date('2030-01-01T08:00:00Z') },
    ]);
    repository.listPendingNotificationLogs.mockResolvedValue([{ id: LOG }]);
    await service.runDue(now);
    expect(repository.claimOccurrence).toHaveBeenCalled();
    expect(notifications.processReminderLog).toHaveBeenCalledWith(LOG);
    expect(events.emitLogsUpdated).toHaveBeenCalledWith([LOG], now);
    expect(repository.markNotificationProcessed).toHaveBeenCalledWith(LOG);
  });

  it('retries durable pending notification work after orchestration failure', async () => {
    const { repository, notifications, service } = setup();
    repository.listPendingNotificationLogs.mockResolvedValue([{ id: LOG }]);
    notifications.processReminderLog.mockRejectedValue(
      new Error('DB unavailable'),
    );
    await service.runDue(now);
    expect(repository.markNotificationProcessed).not.toHaveBeenCalled();
  });

  it('does not process inactive reminders absent from the due query', async () => {
    const { repository, service } = setup();
    await service.runDue(now);
    expect(repository.claimOccurrence).not.toHaveBeenCalled();
  });

  it('passes a bounded catch-up cutoff to durable processing', async () => {
    const { repository, service } = setup();
    repository.listDue.mockResolvedValue([
      { id: REMINDER, nextOccurrenceAt: new Date('2030-01-01T07:00:00Z') },
    ]);
    await service.runDue(now);
    expect(repository.claimOccurrence).toHaveBeenCalledWith(
      REMINDER,
      expect.any(Date),
      now,
      new Date('2030-01-01T07:50:00Z'),
    );
  });

  it('prevents overlapping local ticks while DB constraints protect other instances', async () => {
    const { repository, service } = setup();
    let release!: () => void;
    repository.listDue.mockReturnValue(
      new Promise((resolve) => (release = () => resolve([]))),
    );
    const first = service.runDue(now);
    await expect(service.runDue(now)).resolves.toBeUndefined();
    release();
    await first;
    expect(repository.listDue).toHaveBeenCalledTimes(1);
  });

  it('marks occurrences unconfirmed for an hour as missed and broadcasts them', async () => {
    const { repository, events, service } = setup();
    repository.markUnconfirmedMissed.mockResolvedValue([LOG]);
    await service.runDue(now);
    expect(repository.markUnconfirmedMissed).toHaveBeenCalledWith(
      new Date('2030-01-01T07:05:00Z'),
      expect.any(Number),
    );
    expect(events.emitLogsUpdated).toHaveBeenCalledWith([LOG], now);
  });

  it('tells the managers and the creator, not the member, about a missed reminder', async () => {
    const { repository, notifications, service } = setup();
    repository.listPendingMissedNotices.mockResolvedValue([LOG]);
    repository.findLogsForBroadcast.mockResolvedValue([
      {
        id: LOG,
        reminderId: REMINDER,
        memberId: 'member-grandma',
        scheduledAt: new Date('2030-01-01T01:00:00Z'),
        member: {
          userId: 'user-grandma',
          displayName: 'Bà',
          profile: { fullName: 'Nguyễn Thị A' },
        },
        reminder: {
          familyId: 'family-1',
          creatorUserId: 'user-grandma',
          title: 'Uống thuốc',
        },
      },
    ]);
    repository.managerUserIds.mockResolvedValue(['user-dad', 'user-grandma']);
    await service.runDue(now);
    expect(notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: 'family-1',
        recipientUserIds: ['user-dad'],
        type: 'reminder_missed',
        title: 'Bà đã bỏ lỡ nhắc nhở',
        message: 'Bà chưa xác nhận "Uống thuốc" lúc 08:00.',
        metadata: {
          reminderId: REMINDER,
          reminderLogId: LOG,
          memberId: 'member-grandma',
        },
      }),
    );
  });

  it('names the member as each recipient calls them', async () => {
    const { repository, notifications, service } = setup();
    repository.listPendingMissedNotices.mockResolvedValue([LOG]);
    repository.findLogsForBroadcast.mockResolvedValue([
      {
        id: LOG,
        reminderId: REMINDER,
        memberId: 'member-grandma',
        scheduledAt: new Date('2030-01-01T01:00:00Z'),
        member: { userId: 'user-grandma', displayName: 'Hoa', profile: null },
        reminder: { familyId: 'f', creatorUserId: 'user-son', title: 'Thuốc' },
      },
    ]);
    repository.managerUserIds.mockResolvedValue([
      'user-dad',
      'user-kid',
      'user-son',
    ]);
    repository.kinshipWords.mockResolvedValue(
      new Map([
        ['user-dad', 'mother'],
        ['user-kid', 'paternal_grandmother'],
      ]),
    );
    await service.runDue(now);
    const calls = notifications.notifyFamilyEvent.mock.calls.map(
      ([event]: [{ recipientUserIds: string[]; title: string }]) => [
        event.recipientUserIds,
        event.title,
      ],
    );
    expect(calls).toEqual([
      [['user-dad'], 'Hoa (Mẹ) đã bỏ lỡ nhắc nhở'],
      [['user-kid'], 'Hoa (Bà nội) đã bỏ lỡ nhắc nhở'],
      [['user-son'], 'Hoa đã bỏ lỡ nhắc nhở'],
    ]);
  });

  it('sends nothing when only the member would hear about it', async () => {
    const { repository, notifications, service } = setup();
    repository.listPendingMissedNotices.mockResolvedValue([LOG]);
    repository.findLogsForBroadcast.mockResolvedValue([
      {
        id: LOG,
        reminderId: REMINDER,
        memberId: 'm',
        scheduledAt: now,
        member: { userId: 'u', displayName: null, profile: null },
        reminder: { familyId: 'f', creatorUserId: 'u', title: 'x' },
      },
    ]);
    await service.runDue(now);
    expect(notifications.notifyFamilyEvent).not.toHaveBeenCalled();
  });

  describe('a missed notice that could not be stored', () => {
    const grandma = {
      id: LOG,
      reminderId: REMINDER,
      memberId: 'm',
      scheduledAt: new Date('2030-01-01T01:00:00Z'),
      member: { userId: 'u', displayName: 'Bà', profile: null },
      reminder: { familyId: 'f', creatorUserId: 'u', title: 'Thuốc' },
    };

    it('stays owed and is sent on the next run', async () => {
      const { repository, notifications, service } = setup();
      const owed = new Set([LOG]);
      repository.listPendingMissedNotices.mockImplementation(() =>
        Promise.resolve([...owed]),
      );
      repository.markNotificationProcessed.mockImplementation((id: string) => {
        owed.delete(id);
        return Promise.resolve({ count: 1 });
      });
      repository.findLogsForBroadcast.mockImplementation((ids: string[]) =>
        Promise.resolve(ids.map(() => grandma)),
      );
      repository.managerUserIds.mockResolvedValue(['user-dad']);
      notifications.notifyFamilyEvent.mockRejectedValueOnce(new Error('db'));

      await service.runDue(now);
      expect(owed).toEqual(new Set([LOG]));
      await service.runDue(now);
      expect(owed.size).toBe(0);
      expect(notifications.notifyFamilyEvent).toHaveBeenCalledTimes(2);
      expect(notifications.notifyFamilyEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ onceBy: 'reminderLogId' }),
      );
      await service.runDue(now);
      expect(notifications.notifyFamilyEvent).toHaveBeenCalledTimes(2);
    });

    it('is still sent when marking new missed occurrences fails', async () => {
      const { repository, notifications, service } = setup();
      repository.markUnconfirmedMissed.mockRejectedValue(new Error('db'));
      repository.listPendingMissedNotices.mockResolvedValue([LOG]);
      repository.findLogsForBroadcast.mockResolvedValue([grandma]);
      repository.managerUserIds.mockResolvedValue(['user-dad']);
      await service.runDue(now);
      expect(notifications.notifyFamilyEvent).toHaveBeenCalledTimes(1);
    });
  });
});
