import { PrismaService } from '../../infrastructure/database/prisma.service';
import { RemindersRepository } from './reminders.repository';
import { createReminderSchema } from './dto/reminder.dto';
const now = new Date('2030-01-01T08:30:00Z');
const setup = () => {
  const log = {
    id: 'log',
    memberId: 'target',
    status: 'due',
    scheduledAt: new Date('2030-01-01T08:00:00Z'),
    reminder: {
      familyId: 'family',
      isActive: true,
      targets: [{ memberId: 'target' }],
    },
  };
  const actor = {
    id: 'manager',
    userId: 'manager',
    canManageCare: true,
    isHired: false,
    careScopes: [],
    family: { ownerUserId: 'manager' },
    displayName: 'Văn Huy',
    profile: { fullName: 'Huy' },
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    reminderLog: {
      findFirst: jest.fn().mockResolvedValue(log),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        ...log,
        status: 'completed',
        completedByUserId: 'manager',
        completedByName: 'Văn Huy',
      }),
    },
    familyMember: { findFirst: jest.fn().mockResolvedValue(actor) },
    reminderResend: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'request', createdAt: now }),
    },
  };
  const prisma = {
    $transaction: jest.fn((f: (t: typeof tx) => unknown) => f(tx)),
  };
  return {
    tx,
    log,
    actor,
    repo: new RemindersRepository(prisma as unknown as PrismaService),
  };
};
describe('reminder care actions', () => {
  it.each(['expired', 'cancelled', 'removed'])(
    'blocks %s confirmations by the recipient and manager',
    async (reason) => {
      const { repo, tx, log } = setup();
      if (reason === 'expired')
        log.scheduledAt = new Date(now.getTime() - 3600000);
      if (reason === 'cancelled')
        Object.assign(log.reminder, { cancelledThrough: now });
      if (reason === 'removed') log.reminder.targets = [];
      expect(await repo.completeLog('child', 'log', null, now)).toEqual({
        outcome: 'missed',
      });
      expect(await repo.careAction('manager', 'log', 'complete', now)).toEqual({
        outcome: 'missed',
      });
      expect(tx.reminderLog.updateMany).not.toHaveBeenCalled();
    },
  );
  it('denies non managers and caregivers outside scope', async () => {
    const { tx, repo, actor } = setup();
    tx.familyMember.findFirst.mockResolvedValueOnce(null);
    expect(await repo.careAction('stranger', 'log', 'complete', now)).toEqual({
      outcome: 'forbidden',
    });
    tx.familyMember.findFirst.mockResolvedValueOnce({
      ...actor,
      isHired: true,
      family: { ownerUserId: 'other' },
      careScopes: [],
    });
    expect(await repo.careAction('manager', 'log', 'resend', now)).toEqual({
      outcome: 'forbidden',
    });
    expect(tx.reminderLog.updateMany).not.toHaveBeenCalled();
    expect(tx.reminderResend.create).not.toHaveBeenCalled();
  });
  it('records actor attribution and never overwrites a completed log', async () => {
    const { tx, repo, log } = setup();
    expect(
      await repo.careAction('manager', 'log', 'complete', now),
    ).toMatchObject({ outcome: 'completed', changed: true });
    expect(tx.reminderLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          completedByUserId: 'manager',
          completedByName: 'Văn Huy',
          completedAt: now,
        }),
      }),
    );
    tx.reminderLog.findFirst.mockResolvedValueOnce({
      ...log,
      status: 'completed',
    });
    expect(
      await repo.careAction('manager', 'log', 'complete', now),
    ).toMatchObject({ outcome: 'completed', changed: false });
    expect(tx.reminderLog.updateMany).toHaveBeenCalledTimes(1);
  });
  it.each(['complete', 'resend'] as const)(
    'refuses %s at the original 60 minute deadline',
    async (action) => {
      const { tx, repo } = setup();
      expect(
        await repo.careAction(
          'manager',
          'log',
          action,
          new Date('2030-01-01T09:00:00Z'),
        ),
      ).toEqual({ outcome: 'missed' });
      expect(tx.reminderLog.updateMany).not.toHaveBeenCalled();
      expect(tx.reminderResend.create).not.toHaveBeenCalled();
    },
  );
  it('queues durable resend requests with one-minute cooldown, leaving schedule untouched', async () => {
    const { tx, repo } = setup();
    expect(
      await repo.careAction('manager', 'log', 'resend', now),
    ).toMatchObject({ outcome: 'resent' });
    expect(tx.reminderResend.create).toHaveBeenCalledWith({
      data: { logId: 'log', requestedByUserId: 'manager', createdAt: now },
    });
    expect(tx.reminderLog.updateMany).not.toHaveBeenCalled();
    tx.reminderResend.findFirst.mockResolvedValueOnce({ id: 'request' });
    expect(await repo.careAction('manager', 'log', 'resend', now)).toEqual({
      outcome: 'cooldown',
    });
  });
  it('allows the last occurrence after the schedule finishes', async () => {
    const { tx, repo, log } = setup();
    tx.reminderLog.findFirst.mockResolvedValueOnce({
      ...log,
      reminder: { ...log.reminder, isActive: false, cancelledThrough: null },
    });
    expect(
      await repo.careAction('manager', 'log', 'resend', now),
    ).toMatchObject({ outcome: 'resent' });
  });
  it('does not send a manually paused reminder', async () => {
    const { tx, repo, log } = setup();
    tx.reminderLog.findFirst.mockResolvedValueOnce({
      ...log,
      reminder: { ...log.reminder, isActive: false, cancelledThrough: now },
    });
    expect(await repo.careAction('manager', 'log', 'resend', now)).toEqual({
      outcome: 'missed',
    });
  });
  it('validates monthly days at the API boundary', () => {
    const schedule = {
      type: 'monthly',
      timeOfDay: '08:00',
      timezone: 'UTC',
      startsOn: '2030-01-01',
      dayOfMonth: 31,
    };
    const dto = {
      familyId: '11111111-1111-4111-8111-111111111111',
      title: 'Reminder',
      targetMemberIds: ['22222222-2222-4222-8222-222222222222'],
      schedule,
    };
    expect(createReminderSchema.safeParse(dto).success).toBe(true);
    expect(
      createReminderSchema.safeParse({
        ...dto,
        schedule: { ...schedule, dayOfMonth: 32 },
      }).success,
    ).toBe(false);
  });
});
