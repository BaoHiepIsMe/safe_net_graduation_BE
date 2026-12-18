import { ErrorCode } from '../../common/constants/error-codes';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { FamilyAccessService } from '../families/family-access.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  fallListQuerySchema,
  fallSummaryQuerySchema,
} from './dto/fall-event.dto';
import { FallEventsRepository } from './fall-events.repository';
import { FallEventsService } from './fall-events.service';

const USER = '11111111-1111-4111-8111-111111111111';
const FAMILY = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const CHILD = '55555555-5555-4555-8555-555555555555';
const SINCE = '2026-11-16T00:00:00+07:00';
const UNTIL = '2026-12-16T00:00:00+07:00';

describe('fall history period and summary', () => {
  const setup = (canManageCare = true) => {
    const prisma = {
      fallEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        groupBy: jest.fn().mockResolvedValue([
          { status: 'sos_sent', _count: { _all: 2 } },
          { status: 'resolved', _count: { _all: 1 } },
          { status: 'false_alarm', _count: { _all: 3 } },
        ]),
      },
    };
    const repository = new FallEventsRepository(prisma as never);
    jest.spyOn(repository, 'familyMembers').mockResolvedValue([
      {
        id: ME,
        userId: USER,
        isCareRecipient: false,
        profile: { dateOfBirth: null },
      },
      {
        id: CHILD,
        userId: 'child',
        isCareRecipient: true,
        profile: { dateOfBirth: null },
      },
    ] as never);
    const access = {
      requireAcceptedMember: jest.fn().mockResolvedValue({
        id: ME,
        userId: USER,
        canManageCare,
        isHired: false,
        careScopes: [],
        family: { ownerUserId: USER },
      }),
    };
    const service = new FallEventsService(
      repository,
      access as unknown as FamilyAccessService,
      { emitToUser: jest.fn() } as unknown as RealtimeGateway,
      {} as unknown as NotificationsService,
    );
    return { prisma, service };
  };

  it('the list filters on detectedAt within the period', async () => {
    const { prisma, service } = setup();
    await service.list(USER, FAMILY, {
      limit: 20,
      since: SINCE,
      until: UNTIL,
    });
    const where = prisma.fallEvent.findMany.mock.calls[0][0].where;
    expect(where.AND).toContainEqual({
      detected_at: { gte: new Date(SINCE), lt: new Date(UNTIL) },
    });
  });

  it('without a period the list is not limited in time', async () => {
    const { prisma, service } = setup();
    await service.list(USER, FAMILY, { limit: 20 });
    const where = prisma.fallEvent.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).not.toContain('detected_at');
  });

  it('the summary counts every status, zero when none', async () => {
    const { prisma, service } = setup();
    const result = await service.summary(USER, FAMILY, { since: SINCE });

    expect(result).toEqual({
      since: SINCE,
      until: null,
      total: 6,
      byStatus: {
        detected: 0,
        sos_sent: 2,
        confirmed_ok: 0,
        resolved: 1,
        false_alarm: 3,
      },
    });
    const args = prisma.fallEvent.groupBy.mock.calls[0][0];
    expect(args.by).toEqual(['status']);
    expect(args.where.family_id).toBe(FAMILY);
    expect(args.where.AND).toContainEqual({
      detected_at: { gte: new Date(SINCE) },
    });
  });

  it('the summary counts the same people as the list', async () => {
    const { prisma, service } = setup();
    await service.summary(USER, FAMILY, {});
    const who = prisma.fallEvent.groupBy.mock.calls[0][0].where.AND[0];
    // Me and the care recipient, plus falls from cameras watching either.
    expect(who.OR[0]).toEqual({ member_id: { in: [ME, CHILD] } });
    expect(who.OR[1]).toEqual({
      source_type: 'camera',
      Camera: { monitoredMembers: { some: { memberId: { in: [ME, CHILD] } } } },
    });

    // One member: their falls and those of the cameras watching them.
    await service.summary(USER, FAMILY, { memberId: CHILD });
    const one = prisma.fallEvent.groupBy.mock.calls[1][0].where.AND[0];
    expect(one.OR[0]).toEqual({ member_id: { in: [CHILD] } });
    expect(one.OR[1]).toMatchObject({ source_type: 'camera' });
  });

  it('a plain member cannot count someone else', async () => {
    const { service } = setup(false);
    await expect(
      service.summary(USER, FAMILY, { memberId: CHILD }),
    ).rejects.toMatchObject({ code: ErrorCode.FAMILY_ACCESS_DENIED });
  });

  it('validates the period', () => {
    expect(
      fallListQuerySchema.safeParse({ since: SINCE, until: UNTIL }).success,
    ).toBe(true);
    expect(
      fallSummaryQuerySchema.safeParse({ since: UNTIL, until: SINCE }),
    ).toMatchObject({ success: false });
    expect(
      fallSummaryQuerySchema.safeParse({ since: '2026-11-16' }).success,
    ).toBe(false);
    expect(fallSummaryQuerySchema.safeParse({ limit: 5 }).success).toBe(false);
  });
});
