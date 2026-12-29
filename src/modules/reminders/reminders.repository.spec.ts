import { ConflictError } from '../../common/errors/app.error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { RemindersRepository } from './reminders.repository';

const USER = '11111111-1111-4111-8111-111111111111';
const FAMILY = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const REMINDER = '44444444-4444-4444-8444-444444444444';
const occurrence = new Date('2030-01-01T08:00:00Z');

const schedule = {
  scheduleType: 'once' as const,
  timezone: 'UTC',
  startAt: occurrence,
  endAt: occurrence,
  scheduleRule: null,
  nextOccurrenceAt: occurrence,
};

describe('RemindersRepository', () => {
  const setup = () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      familyMember: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'manager-member',
          userId: USER,
          canManageCare: true,
          isHired: false,
          careScopes: [],
          family: { ownerUserId: USER },
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: MEMBER,
            userId: 'child-user',
            isCareRecipient: false,
            profile: { dateOfBirth: new Date('2016-01-01T00:00:00Z') },
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      reminder: {
        create: jest.fn().mockResolvedValue({ id: REMINDER }),
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: REMINDER, familyId: FAMILY }),
        findFirst: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: REMINDER }),
      },
      reminderTarget: {
        findMany: jest.fn().mockResolvedValue([{ memberId: MEMBER }]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      reminderLog: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ id: MEMBER }]),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
      reminder: { findMany: jest.fn(), findFirst: jest.fn() },
      reminderLog: { findMany: jest.fn(), updateMany: jest.fn() },
    };
    return {
      tx,
      prisma,
      repository: new RemindersRepository(prisma as unknown as PrismaService),
    };
  };

  it('filters out archived families before applying the batch size', async () => {
    const { repository, prisma } = setup();
    await repository.listDue(occurrence, 50);
    expect(prisma.reminder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 50,
        where: expect.objectContaining({ family: { status: 'active' } }),
      }),
    );
  });

  it('announces only rows claimed by this worker', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([{ id: 'two' }]);
    const repo = new RemindersRepository({
      $queryRaw,
    } as unknown as PrismaService);
    await expect(repo.markUnconfirmedMissed(occurrence, 50)).resolves.toEqual([
      'two',
    ]);
    const query = $queryRaw.mock.calls[0][0] as {
      sql: string;
      values: unknown[];
    };
    expect(query.values).toEqual(['due', occurrence, 50, 'missed', 'due']);
    expect(query.sql).toContain("m.status = 'accepted'");
    expect(query.sql).toContain('t.member_id = l.member_id');
    expect(query.sql).toMatch(
      /l.scheduled_at > r.cancelled_through[\s\S]+LIMIT[\s\S]+FOR UPDATE OF l SKIP LOCKED/,
    );
    expect(query.sql).not.toContain('r.is_active');
    // The managers' notice is owed from the same write on.
    expect(query.sql).toContain('notification_processed_at = NULL');
  });

  it('lists only recent missed occurrences still owing a notice', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([{ id: 'one' }]);
    const repo = new RemindersRepository({
      $queryRaw,
    } as unknown as PrismaService);
    await expect(
      repo.listPendingMissedNotices(occurrence, 50),
    ).resolves.toEqual(['one']);
    const query = $queryRaw.mock.calls[0][0] as {
      sql: string;
      values: unknown[];
    };
    expect(query.values).toEqual(['missed', occurrence, 15 * 60_000, 50]);
    expect(query.sql).toContain('l.notification_processed_at IS NULL');
  });

  const dto = {
    familyId: FAMILY,
    title: 'Reminder',
    schedule: {
      type: 'once' as const,
      occurrenceAt: occurrence.toISOString(),
      timezone: 'UTC',
    },
    targetMemberIds: [MEMBER],
  };

  it('reuses the same reminder and rejects key reuse with another title', async () => {
    const { repository, tx } = setup();
    const keyed = { ...dto, clientRequestId: REMINDER };
    tx.reminder.findUnique.mockResolvedValueOnce(null);
    await repository.create(USER, keyed, schedule);
    tx.reminder.findUnique.mockResolvedValue({
      ...tx.reminder.create.mock.calls[0][0].data,
      id: REMINDER,
    });
    await expect(
      repository.create(USER, keyed, schedule),
    ).resolves.toMatchObject({ outcome: 'reused' });
    await expect(
      repository.create(USER, { ...keyed, title: 'other' }, schedule),
    ).rejects.toThrow(ConflictError);
    expect(tx.reminder.create).toHaveBeenCalledTimes(1);
  });

  it('creates reminder and validated targets in one transaction', async () => {
    const { prisma, tx, repository } = setup();
    await expect(repository.create(USER, dto, schedule)).resolves.toMatchObject(
      {
        outcome: 'created',
      },
    );
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.reminder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorUserId: USER,
          targets: { create: [{ memberId: MEMBER }] },
        }),
      }),
    );
  });

  it('stores a one-time rule as SQL NULL, not JSON null (DB check constraint)', async () => {
    const { tx, repository } = setup();
    await repository.create(USER, dto, schedule);
    const data = tx.reminder.create.mock.calls[0][0].data;
    expect(data.scheduleRule).toBe(Prisma.DbNull);
  });

  it('rejects non-manager creation before writing', async () => {
    const { tx, repository } = setup();
    tx.familyMember.findFirst.mockResolvedValue(null);
    await expect(repository.create(USER, dto, schedule)).resolves.toEqual({
      outcome: 'forbidden',
    });
    expect(tx.reminder.create).not.toHaveBeenCalled();
  });

  it('rejects foreign or pending targets before writing', async () => {
    const { tx, repository } = setup();
    tx.familyMember.findMany.mockResolvedValue([]);
    await expect(repository.create(USER, dto, schedule)).resolves.toEqual({
      outcome: 'invalid_target',
    });
    expect(tx.reminder.create).not.toHaveBeenCalled();
  });

  it('rejects targets that the care manager cannot manage (self or out of hired scope)', async () => {
    const { tx, repository } = setup();
    tx.familyMember.findMany.mockResolvedValueOnce([
      {
        id: MEMBER,
        userId: USER,
        isCareRecipient: true,
        profile: { dateOfBirth: new Date('1980-01-01') },
      },
    ]);
    await expect(repository.create(USER, dto, schedule)).resolves.toEqual({
      outcome: 'invalid_target',
    });

    tx.familyMember.findFirst.mockResolvedValueOnce({
      id: '88888888-8888-4888-8888-888888888888',
      userId: USER,
      canManageCare: true,
      isHired: true,
      careScopes: [],
      family: { ownerUserId: '77777777-7777-4777-8777-777777777777' },
    });
    tx.familyMember.findMany.mockResolvedValueOnce([
      {
        id: MEMBER,
        userId: '99999999-9999-4999-8999-999999999999',
        isCareRecipient: true,
        profile: { dateOfBirth: new Date('1950-01-01') },
      },
    ]);
    await expect(repository.create(USER, dto, schedule)).resolves.toEqual({
      outcome: 'invalid_target',
    });
  });

  describe('reminding oneself', () => {
    const plainMember = (id: string) => ({
      id,
      userId: USER,
      canManageCare: false,
      isHired: false,
      careScopes: [],
      family: { ownerUserId: 'owner-user' },
    });
    const self = {
      id: MEMBER,
      userId: USER,
      isCareRecipient: false,
      profile: { dateOfBirth: new Date('1990-01-01') },
    };

    it('any member may create a reminder for themself', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue(plainMember(MEMBER));
      tx.familyMember.findMany.mockResolvedValue([self]);
      await expect(
        repository.create(USER, dto, schedule),
      ).resolves.toMatchObject({ outcome: 'created' });
    });

    it('a manager may include themself among the recipients', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue({
        ...plainMember(MEMBER),
        canManageCare: true,
      });
      tx.familyMember.findMany.mockResolvedValue([self]);
      await expect(
        repository.create(USER, dto, schedule),
      ).resolves.toMatchObject({ outcome: 'created' });
    });

    it('a member who is not a manager cannot remind someone else', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue(plainMember('own-member'));
      await expect(repository.create(USER, dto, schedule)).resolves.toEqual({
        outcome: 'invalid_target',
      });
      expect(tx.reminder.create).not.toHaveBeenCalled();
    });

    it('edits only their own reminder', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue(plainMember(MEMBER));
      tx.reminder.findUnique.mockResolvedValue({
        id: REMINDER,
        familyId: FAMILY,
        creatorUserId: USER,
      });
      await expect(
        repository.update(
          USER,
          REMINDER,
          { title: 'Uống nước' },
          undefined,
          undefined,
        ),
      ).resolves.toMatchObject({ outcome: 'updated' });

      tx.familyMember.findFirst.mockResolvedValue(plainMember('own-member'));
      await expect(
        repository.update(
          USER,
          REMINDER,
          { title: 'Of someone else' },
          undefined,
          undefined,
        ),
      ).resolves.toEqual({ outcome: 'not_found' });

      // A manager's reminder for this member stays the manager's.
      tx.familyMember.findFirst.mockResolvedValue(plainMember(MEMBER));
      tx.reminder.findUnique.mockResolvedValue({
        id: REMINDER,
        familyId: FAMILY,
        creatorUserId: 'manager-user',
      });
      await expect(
        repository.update(
          USER,
          REMINDER,
          { title: 'Changed by recipient' },
          undefined,
          undefined,
        ),
      ).resolves.toEqual({ outcome: 'not_found' });
    });
  });

  it('propagates transaction failure without attempting a partial target write', async () => {
    const { tx, repository } = setup();
    tx.reminder.create.mockRejectedValue(new Error('transaction rollback'));
    await expect(repository.create(USER, dto, schedule)).rejects.toThrow(
      'transaction rollback',
    );
    expect(tx.reminderTarget.createMany).not.toHaveBeenCalled();
  });

  it('uses actor authorization and one advisory lock for atomic target updates', async () => {
    const { tx, repository } = setup();
    await repository.update(
      USER,
      REMINDER,
      { targetMemberIds: [MEMBER] },
      undefined,
      undefined,
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.reminderTarget.deleteMany).toHaveBeenCalledWith({
      where: { reminderId: REMINDER },
    });
    expect(tx.reminderTarget.createMany).toHaveBeenCalled();
    expect(tx.reminderLog.createMany).not.toHaveBeenCalled();
  });

  it('refuses a hired caregiver editing a reminder for someone outside their scope', async () => {
    const { tx, repository } = setup();
    tx.familyMember.findFirst.mockResolvedValue({
      id: 'hired-member',
      userId: USER,
      canManageCare: true,
      isHired: true,
      careScopes: [{ targetMemberId: 'someone-else' }],
      family: { ownerUserId: 'owner-user' },
    });
    await expect(
      repository.update(
        USER,
        REMINDER,
        { title: 'Changed' },
        undefined,
        undefined,
      ),
    ).resolves.toEqual({ outcome: 'forbidden' });
    await expect(repository.deactivate(USER, REMINDER)).resolves.toEqual({
      outcome: 'forbidden',
    });
    expect(tx.reminder.update).not.toHaveBeenCalled();
    expect(tx.reminderTarget.deleteMany).not.toHaveBeenCalled();
  });

  it('lets a hired caregiver edit when every recipient is in scope', async () => {
    const { tx, repository } = setup();
    tx.familyMember.findFirst.mockResolvedValue({
      id: 'hired-member',
      userId: USER,
      canManageCare: true,
      isHired: true,
      careScopes: [{ targetMemberId: MEMBER }],
      family: { ownerUserId: 'owner-user' },
    });
    await expect(
      repository.update(
        USER,
        REMINDER,
        { title: 'Changed' },
        undefined,
        undefined,
      ),
    ).resolves.toMatchObject({ outcome: 'updated' });
  });

  describe('the "zones & reminders" right (screen 02.9)', () => {
    const managerWithoutRight = {
      id: 'manager-member',
      userId: USER,
      canManageCare: true,
      canManageZones: false,
      isHired: false,
      careScopes: [],
      family: { ownerUserId: 'owner-user' },
    };

    it('a manager without it cannot remind someone else', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue(managerWithoutRight);
      await expect(repository.create(USER, dto, schedule)).resolves.toEqual({
        outcome: 'invalid_target',
      });
      expect(tx.reminder.create).not.toHaveBeenCalled();
    });

    it('a manager without it still reminds themself', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue({
        ...managerWithoutRight,
        id: MEMBER,
      });
      tx.familyMember.findMany.mockResolvedValue([
        {
          id: MEMBER,
          userId: USER,
          isCareRecipient: false,
          profile: { dateOfBirth: new Date('1990-01-01') },
        },
      ]);
      await expect(
        repository.create(USER, dto, schedule),
      ).resolves.toMatchObject({ outcome: 'created' });
    });

    it('a manager without it cannot change or stop a reminder for someone else', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue(managerWithoutRight);
      await expect(
        repository.update(
          USER,
          REMINDER,
          { title: 'Changed' },
          undefined,
          undefined,
        ),
      ).resolves.toEqual({ outcome: 'forbidden' });
      await expect(repository.deactivate(USER, REMINDER)).resolves.toEqual({
        outcome: 'forbidden',
      });
      expect(tx.reminder.update).not.toHaveBeenCalled();
    });

    it('the owner holds it even when it is stored off', async () => {
      const { tx, repository } = setup();
      tx.familyMember.findFirst.mockResolvedValue({
        ...managerWithoutRight,
        family: { ownerUserId: USER },
      });
      await expect(
        repository.create(USER, dto, schedule),
      ).resolves.toMatchObject({ outcome: 'created' });
    });
  });

  it('claims one durable occurrence and advances schedule inside one serializable transaction', async () => {
    const { tx, repository } = setup();
    tx.reminder.findFirst.mockResolvedValue({
      id: REMINDER,
      familyId: FAMILY,
      scheduleType: 'once',
      timezone: 'UTC',
      startAt: occurrence,
      endAt: occurrence,
      scheduleRule: null,
      targets: [{ memberId: MEMBER, member: { familyId: FAMILY } }],
    });
    const result = await repository.claimOccurrence(
      REMINDER,
      occurrence,
      new Date('2030-01-01T08:01:00Z'),
      new Date('2030-01-01T07:46:00Z'),
    );
    expect(result).toMatchObject({ outcome: 'due' });
    expect(tx.reminderLog.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(tx.reminder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isActive: false }),
      }),
    );
  });

  it('marks stale occurrences missed without notification work', async () => {
    const { tx, repository } = setup();
    tx.reminder.findFirst.mockResolvedValue({
      id: REMINDER,
      familyId: FAMILY,
      scheduleType: 'once',
      timezone: 'UTC',
      startAt: occurrence,
      endAt: occurrence,
      scheduleRule: null,
      targets: [{ memberId: MEMBER, member: { familyId: FAMILY } }],
    });
    const result = await repository.claimOccurrence(
      REMINDER,
      occurrence,
      new Date('2030-01-01T09:00:00Z'),
      new Date('2030-01-01T08:45:00Z'),
    );
    expect(result).toEqual({ outcome: 'missed', dueLogIds: [] });
    expect(tx.reminderLog.findMany).not.toHaveBeenCalled();
  });

  it('requires current accepted active-family membership even for the creator', async () => {
    const { prisma, repository } = setup();
    prisma.reminder.findFirst.mockResolvedValue(null);
    await repository.findVisible(USER, REMINDER);
    expect(prisma.reminder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            expect.objectContaining({
              creatorUserId: USER,
              family: expect.objectContaining({
                status: 'active',
                members: {
                  some: expect.objectContaining({
                    userId: USER,
                    status: 'accepted',
                  }),
                },
              }),
            }),
          ]),
        }),
      }),
    );
  });
});
