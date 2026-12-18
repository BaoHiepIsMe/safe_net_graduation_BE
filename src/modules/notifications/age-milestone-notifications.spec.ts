import {
  adultBirthday,
  createMemberTurningAdultNotifications,
  createProfileTurnedAdultNotification,
  listAgeMilestoneCandidates,
  turnedAdultRecently,
  turnsAdultSoon,
} from './age-milestone-notifications';
import { AgeMilestoneSchedulerService } from './age-milestone-scheduler.service';
import { NotificationsService } from './notifications.service';

const utc = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
// 2026-12-05 09:00 in Vietnam.
const NOW = new Date('2026-12-05T02:00:00.000Z');

describe('age milestone dates', () => {
  it('the notice window opens 30 days ahead and closes on the birthday', () => {
    expect(turnsAdultSoon(utc('2009-01-04'), NOW)).toBe(true); // 30 days
    expect(turnsAdultSoon(utc('2009-01-05'), NOW)).toBe(false); // 31 days
    expect(turnsAdultSoon(utc('2008-12-06'), NOW)).toBe(true); // tomorrow
    expect(turnsAdultSoon(utc('2008-12-05'), NOW)).toBe(false); // today
    expect(turnsAdultSoon(null, NOW)).toBe(false);
  });

  it('greets on the birthday and up to 7 days after', () => {
    expect(turnedAdultRecently(utc('2008-12-05'), NOW)).toBe(true);
    expect(turnedAdultRecently(utc('2008-11-29'), NOW)).toBe(true);
    expect(turnedAdultRecently(utc('2008-11-27'), NOW)).toBe(false);
    expect(turnedAdultRecently(utc('2008-12-06'), NOW)).toBe(false);
  });

  it('uses the Vietnam calendar day', () => {
    // 2026-12-04 18:00 UTC is already 5 December in Vietnam.
    const lateUtc = new Date('2026-12-04T18:00:00.000Z');
    expect(turnedAdultRecently(utc('2008-12-05'), lateUtc)).toBe(true);
  });

  it('a 29 February birthday counts from 1 March in a common year', () => {
    expect(adultBirthday(utc('2008-02-29'))).toBe('2026-03-01');
    expect(adultBirthday(utc('2012-02-29'))).toBe('2030-03-01');
    expect(adultBirthday(utc('2006-02-28'))).toBe('2024-02-28');
    expect(adultBirthday(utc('2010-07-15'))).toBe('2028-07-15');
    expect(turnsAdultSoon(utc('2008-02-29'), utc('2026-02-28'))).toBe(true);
    expect(turnedAdultRecently(utc('2008-02-29'), utc('2026-03-01'))).toBe(
      true,
    );
  });
});

function fakeTx(options: {
  member?: Record<string, unknown> | null;
  managers?: string[];
  existing?: string[];
  profileDob?: Date | null;
}) {
  const created: Array<Record<string, any>> = [];
  const tx: any = {
    familyMember: {
      findFirst: jest.fn().mockResolvedValue(options.member ?? null),
      findMany: jest.fn().mockResolvedValue(
        (options.managers ?? []).map((userId) => ({
          userId,
          isHired: false,
          careScopes: [],
          family: { ownerUserId: 'owner' },
        })),
      ),
    },
    profile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.profileDob === undefined
            ? null
            : { id: 'teen-user', dateOfBirth: options.profileDob },
        ),
      findMany: jest.fn(({ where }: any) =>
        Promise.resolve(
          (where.id.in as string[]).map((id) => ({
            id,
            UserSetting: { pushNotificationsEnabled: true },
            Device: [{ id: `device-${id}` }],
          })),
        ),
      ),
    },
    notification: {
      findUnique: jest.fn(({ where }: any) =>
        Promise.resolve(
          (options.existing ?? []).includes(
            where.recipient_user_id_related_table_related_id.recipient_user_id,
          )
            ? { id: 'old' }
            : null,
        ),
      ),
      create: jest.fn(({ data }: any) => {
        created.push(data);
        return Promise.resolve({ id: `n-${created.length}`, ...data });
      }),
    },
    notificationDelivery: { createMany: jest.fn().mockResolvedValue({}) },
  };
  return { tx, created };
}

const teen = {
  id: 'member-1',
  familyId: 'family-1',
  userId: 'teen-user',
  displayName: 'Bé Na',
  familyLabel: 'daughter',
  family: { familyName: 'Nhà Na' },
  profile: { fullName: 'Nguyễn Na', dateOfBirth: utc('2008-12-20') },
};

describe('createMemberTurningAdultNotifications', () => {
  it('tells each care manager once, not the teen', async () => {
    const { tx, created } = fakeTx({
      member: teen,
      managers: ['mom', 'dad'],
      existing: ['dad'],
    });

    const result = await createMemberTurningAdultNotifications(
      tx,
      'member-1',
      NOW,
    );

    expect(result.map((r) => r.recipientUserId)).toEqual(['mom']);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      notification_type: 'member_turning_18',
      related_table: 'family_member_turning_18',
      related_id: 'member-1',
      family_id: 'family-1',
      metadata: { memberId: 'member-1', birthday: '2026-12-20' },
    });
    expect(created[0].message).toContain('20/12/2026');
    expect(tx.familyMember.findMany.mock.calls[0][0].where.userId).toEqual({
      not: 'teen-user',
    });
    expect(tx.notificationDelivery.createMany).toHaveBeenCalledTimes(1);
  });

  it('does nothing outside the window or for a gone member', async () => {
    const outside = fakeTx({
      member: {
        ...teen,
        profile: { ...teen.profile, dateOfBirth: utc('2009-06-01') },
      },
      managers: ['mom'],
    });
    expect(
      await createMemberTurningAdultNotifications(outside.tx, 'member-1', NOW),
    ).toEqual([]);

    const gone = fakeTx({ member: null, managers: ['mom'] });
    expect(
      await createMemberTurningAdultNotifications(gone.tx, 'member-1', NOW),
    ).toEqual([]);
    expect(gone.created).toHaveLength(0);
  });
});

describe('createProfileTurnedAdultNotification', () => {
  it('greets the new adult once', async () => {
    const { tx, created } = fakeTx({ profileDob: utc('2008-12-05') });
    const result = await createProfileTurnedAdultNotification(
      tx,
      'teen-user',
      NOW,
    );
    expect(result).toHaveLength(1);
    expect(created[0]).toMatchObject({
      recipient_user_id: 'teen-user',
      notification_type: 'member_turned_18',
      related_table: 'profile_turned_18',
      related_id: 'teen-user',
    });

    const again = fakeTx({
      profileDob: utc('2008-12-05'),
      existing: ['teen-user'],
    });
    expect(
      await createProfileTurnedAdultNotification(again.tx, 'teen-user', NOW),
    ).toEqual([]);
  });

  it('a still-minor profile gets nothing', async () => {
    const { tx } = fakeTx({ profileDob: utc('2009-03-01') });
    expect(
      await createProfileTurnedAdultNotification(tx, 'teen-user', NOW),
    ).toEqual([]);
  });
});

describe('listAgeMilestoneCandidates', () => {
  it('skips members and users already notified', async () => {
    const db: any = {
      familyMember: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'm1', profile: { dateOfBirth: utc('2008-12-20') } },
          { id: 'm2', profile: { dateOfBirth: utc('2008-12-21') } },
        ]),
      },
      profile: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'u1', dateOfBirth: utc('2008-12-03') }]),
      },
      notification: {
        findMany: jest.fn(({ where }: any) =>
          Promise.resolve(
            where.related_table === 'family_member_turning_18'
              ? [{ related_id: 'm2' }]
              : [],
          ),
        ),
      },
    };

    await expect(listAgeMilestoneCandidates(db, NOW, 10)).resolves.toEqual({
      turningMemberIds: ['m1'],
      turnedUserIds: ['u1'],
    });
  });
});

describe('NotificationsService.processAgeMilestones', () => {
  it('one failure does not stop the others', async () => {
    const repository: any = {
      listAgeMilestoneCandidates: jest.fn().mockResolvedValue({
        turningMemberIds: ['m1', 'm2'],
        turnedUserIds: ['u1'],
      }),
      createFromMemberTurningAdult: jest
        .fn()
        .mockRejectedValueOnce(new Error('db'))
        .mockResolvedValueOnce([
          { notification: { id: 'n1' }, recipientUserId: 'mom' },
        ]),
      createFromProfileTurnedAdult: jest
        .fn()
        .mockResolvedValue([
          { notification: { id: 'n2' }, recipientUserId: 'u1' },
        ]),
    };
    const service = new NotificationsService(
      repository,
      {} as any,
      {
        emitToUser: jest.fn(),
      } as any,
    );
    const deliver = jest
      .spyOn(service as any, 'deliverNotification')
      .mockResolvedValue(undefined);
    jest.spyOn(service as any, 'mapNotification').mockReturnValue({});

    await expect(service.processAgeMilestones(NOW, 10)).resolves.toBe(2);
    expect(deliver).toHaveBeenCalledTimes(2);
  });
});

describe('AgeMilestoneSchedulerService', () => {
  it('a failed sweep is logged, not thrown', async () => {
    const notifications = {
      processAgeMilestones: jest.fn().mockRejectedValue(new Error('down')),
    };
    const scheduler = new AgeMilestoneSchedulerService(
      notifications as unknown as NotificationsService,
    );
    await expect(scheduler.runDue(NOW)).resolves.toBeUndefined();
    expect(notifications.processAgeMilestones).toHaveBeenCalledWith(NOW, 100);
  });
});
