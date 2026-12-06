import { ErrorCode } from '../../common/constants/error-codes';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { FamilyAccessService } from '../families/family-access.service';
import { NotificationsService } from '../notifications/notifications.service';
import { fallListQuerySchema, reportFallSchema } from './dto/fall-event.dto';
import {
  FALL_OPEN_STATUSES,
  FALL_OUTCOME_STATUS,
} from './fall-events.constants';
import { FallEventsRepository } from './fall-events.repository';
import { FallEventsService } from './fall-events.service';

const USER = '11111111-1111-4111-8111-111111111111';
const CHILD_USER = '22222222-2222-4222-8222-222222222222';
const FAMILY = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const CHILD = '55555555-5555-4555-8555-555555555555';
const ADULT = '66666666-6666-4666-8666-666666666666';
const FALL = '77777777-7777-4777-8777-777777777777';
const REQUEST = '88888888-8888-4888-8888-888888888888';
const SOS_REQUEST = '99999999-9999-4999-8999-999999999999';
const RECENT = new Date(Date.now() - 60_000).toISOString();

const row = (overrides: Record<string, unknown> = {}) => ({
  id: FALL,
  family_id: FAMILY,
  member_id: CHILD,
  source_type: 'phone',
  device_id: null,
  confidence_score: 0.92,
  status: 'sos_sent',
  latitude: 10.8,
  longitude: 106.7,
  detected_at: new Date('2026-11-25T01:00:00Z'),
  resolved_at: null,
  note: null,
  sos_client_request_id: SOS_REQUEST,
  false_alarm_reported_at: null,
  FamilyMember: {
    id: CHILD,
    userId: CHILD_USER,
    displayName: 'Bé An',
    profile: { fullName: null, avatarUrl: null },
  },
  Profile: null,
  ...overrides,
});

describe('FallEventsService', () => {
  const setup = (me: Record<string, unknown> = {}) => {
    const repository = {
      report: jest
        .fn()
        .mockResolvedValue({ created: [row()], reused: [], marked: [] }),
      familyMembers: jest.fn().mockResolvedValue([
        {
          id: ME,
          userId: USER,
          isCareRecipient: false,
          profile: { dateOfBirth: null },
        },
        {
          id: CHILD,
          userId: CHILD_USER,
          isCareRecipient: true,
          profile: { dateOfBirth: null },
        },
        {
          id: ADULT,
          userId: 'adult',
          isCareRecipient: false,
          profile: { dateOfBirth: new Date('1980-01-01') },
        },
      ]),
      list: jest.fn().mockResolvedValue([row()]),
      findInFamily: jest.fn().mockResolvedValue(row()),
      review: jest.fn().mockResolvedValue(true),
      sosEventIds: jest
        .fn()
        .mockResolvedValue(new Map([[SOS_REQUEST, 'sos-1']])),
    };
    const access = {
      requireAcceptedMember: jest.fn().mockResolvedValue({
        id: ME,
        userId: USER,
        canManageCare: true,
        isHired: false,
        careScopes: [],
        family: { ownerUserId: USER },
        ...me,
      }),
      canManage: jest.fn().mockResolvedValue(true),
      listManagersFor: jest.fn().mockResolvedValue([{ userId: USER }]),
    };
    const realtime = { emitToUser: jest.fn() };
    const notifications = { processFallEvent: jest.fn().mockResolvedValue([]) };
    return {
      repository,
      access,
      realtime,
      notifications,
      service: new FallEventsService(
        repository as unknown as FallEventsRepository,
        access as unknown as FamilyAccessService,
        realtime as unknown as RealtimeGateway,
        notifications as unknown as NotificationsService,
      ),
    };
  };

  it('a fall without an SOS also notifies the care managers by push', async () => {
    const { repository, notifications, service } = setup();
    repository.report.mockResolvedValue({
      created: [row({ status: 'detected', sos_client_request_id: null })],
      reused: [],
      marked: [],
    });
    await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: '2026-11-25T01:00:00Z',
      outcome: 'sos_failed',
    });
    expect(notifications.processFallEvent).toHaveBeenCalledWith(FALL);
  });

  it('a fall that sent an SOS or was confirmed ok is not pushed again', async () => {
    const { repository, notifications, service } = setup();
    await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: '2026-11-25T01:00:00Z',
      outcome: 'sos_sent',
      sosClientRequestId: SOS_REQUEST,
    });
    repository.report.mockResolvedValue({
      created: [row({ status: 'confirmed_ok', sos_client_request_id: null })],
      reused: [],
      marked: [],
    });
    await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: '2026-11-25T01:00:00Z',
      outcome: 'confirmed_ok',
    });
    expect(notifications.processFallEvent).not.toHaveBeenCalled();
  });

  it('a retried sos_failed report fills in missed alerts, without a rebroadcast', async () => {
    const { repository, realtime, notifications, service } = setup();
    repository.report.mockResolvedValue({
      created: [],
      reused: [row({ status: 'detected', sos_client_request_id: null })],
      marked: [],
    });
    await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: '2026-11-25T01:00:00Z',
      outcome: 'sos_failed',
    });
    expect(notifications.processFallEvent).toHaveBeenCalledWith(FALL);
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('a failed fall push does not fail the committed report', async () => {
    const { repository, notifications, service } = setup();
    repository.report.mockResolvedValue({
      created: [row({ status: 'detected', sos_client_request_id: null })],
      reused: [],
      marked: [],
    });
    notifications.processFallEvent.mockRejectedValue(new Error('down'));
    await expect(
      service.report(CHILD_USER, {
        clientRequestId: REQUEST,
        detectedAt: '2026-11-25T01:00:00Z',
        outcome: 'sos_failed',
      }),
    ).resolves.toMatchObject({ data: [expect.objectContaining({ id: FALL })] });
  });

  it('stores a report, links its SOS and tells the person and managers', async () => {
    const { realtime, service } = setup();
    const result = await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: '2026-11-25T01:00:00Z',
      outcome: 'sos_sent',
      sosClientRequestId: SOS_REQUEST,
    });
    expect(result.data[0]).toMatchObject({
      status: 'sos_sent',
      sosEventId: 'sos-1',
      location: { latitude: 10.8, longitude: 106.7 },
      member: { displayName: 'Bé An' },
    });
    expect(
      realtime.emitToUser.mock.calls.map((c) => [c[0], c[1]]).sort(),
    ).toEqual([
      [USER, 'fall.reported'],
      [CHILD_USER, 'fall.reported'],
    ]);
  });

  it('a re-sent report is not broadcast again', async () => {
    const { repository, realtime, service } = setup();
    repository.report.mockResolvedValue({
      created: [],
      reused: [row()],
      marked: [],
    });
    const result = await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: '2026-11-25T01:00:00Z',
      outcome: 'confirmed_ok',
    });
    expect(result.data).toHaveLength(1);
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('a false-alarm answer is shown and told to the person and managers', async () => {
    const { repository, realtime, service } = setup();
    const answered = row({
      status: 'confirmed_ok',
      sos_client_request_id: null,
      false_alarm_reported_at: new Date(),
    });
    repository.report.mockResolvedValue({
      created: [],
      reused: [answered],
      marked: [answered],
    });
    const result = await service.report(CHILD_USER, {
      clientRequestId: REQUEST,
      detectedAt: RECENT,
      outcome: 'confirmed_ok',
      falseAlarm: true,
    });
    expect(result.data[0]).toMatchObject({ falseAlarm: true });
    expect(realtime.emitToUser.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [CHILD_USER, 'fall.updated'],
      [USER, 'fall.updated'],
    ]);
  });

  it('a manager sees themself and the care recipients, not other adults', async () => {
    const { repository, service } = setup();
    await service.list(USER, FAMILY, { limit: 20 });
    expect(repository.list.mock.calls[0][1]).toEqual([ME, CHILD]);
  });

  it('a hired caregiver sees only their scope', async () => {
    const { repository, service } = setup({
      isHired: true,
      careScopes: [],
      family: { ownerUserId: 'owner' },
    });
    await service.list(USER, FAMILY, { limit: 20 });
    expect(repository.list.mock.calls[0][1]).toEqual([ME]);
  });

  it('a plain member sees only their own falls', async () => {
    const { repository, service } = setup({ canManageCare: false });
    await service.list(USER, FAMILY, { limit: 20 });
    expect(repository.list.mock.calls[0][1]).toEqual([ME]);
    await expect(
      service.list(USER, FAMILY, { limit: 20, memberId: CHILD }),
    ).rejects.toMatchObject({ code: ErrorCode.FAMILY_ACCESS_DENIED });
  });

  it('hides a fall of someone the caller cannot see', async () => {
    const { repository, service } = setup({ canManageCare: false });
    repository.findInFamily.mockResolvedValue(row());
    await expect(service.detail(USER, FAMILY, FALL)).rejects.toMatchObject({
      code: ErrorCode.FALL_EVENT_NOT_FOUND,
    });
  });

  it('a manager resolves a fall once', async () => {
    const { repository, realtime, service } = setup();
    repository.findInFamily
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(
        row({ status: 'resolved', Profile: { id: USER, fullName: 'Ba' } }),
      );
    const result = await service.review(USER, FAMILY, FALL, {
      status: 'resolved',
    });
    expect(result).toMatchObject({
      status: 'resolved',
      resolvedBy: { fullName: 'Ba' },
    });
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER,
      'fall.updated',
      expect.anything(),
    );

    repository.findInFamily.mockResolvedValue(row({ status: 'resolved' }));
    repository.review.mockResolvedValue(false);
    await expect(
      service.review(USER, FAMILY, FALL, { status: 'false_alarm' }),
    ).rejects.toMatchObject({ code: ErrorCode.FALL_EVENT_ALREADY_RESOLVED });
  });

  it('only a care manager may resolve', async () => {
    const { access, service } = setup();
    access.canManage.mockResolvedValue(false);
    await expect(
      service.review(USER, FAMILY, FALL, { status: 'resolved' }),
    ).rejects.toMatchObject({ code: ErrorCode.FAMILY_ACCESS_DENIED });
  });
});

describe('reportFallSchema', () => {
  const base = {
    clientRequestId: REQUEST,
    detectedAt: RECENT,
    outcome: 'confirmed_ok',
  };

  it('accepts a minimal report and a full SOS one', () => {
    expect(reportFallSchema.safeParse(base).success).toBe(true);
    expect(
      reportFallSchema.safeParse({
        ...base,
        outcome: 'sos_sent',
        sosClientRequestId: SOS_REQUEST,
        confidence: 0.9,
        latitude: 10.8,
        longitude: 106.7,
      }).success,
    ).toBe(true);
  });

  it('rejects half a location, an SOS link without an SOS and bad values', () => {
    expect(reportFallSchema.safeParse({ ...base, latitude: 10 }).success).toBe(
      false,
    );
    expect(
      reportFallSchema.safeParse({ ...base, sosClientRequestId: SOS_REQUEST })
        .success,
    ).toBe(false);
    expect(
      reportFallSchema.safeParse({ ...base, outcome: 'resolved' }).success,
    ).toBe(false);
    expect(reportFallSchema.safeParse({ ...base, confidence: 2 }).success).toBe(
      false,
    );
    expect(
      reportFallSchema.safeParse({ ...base, memberId: REQUEST }).success,
    ).toBe(false);
  });

  it('takes falseAlarm only as true and only with confirmed_ok', () => {
    const base = { clientRequestId: REQUEST, detectedAt: RECENT };
    expect(
      reportFallSchema.safeParse({
        ...base,
        outcome: 'confirmed_ok',
        falseAlarm: true,
      }).success,
    ).toBe(true);
    expect(
      reportFallSchema.safeParse({
        ...base,
        outcome: 'confirmed_ok',
        falseAlarm: false,
      }).success,
    ).toBe(false);
    expect(
      reportFallSchema.safeParse({
        ...base,
        outcome: 'sos_failed',
        falseAlarm: true,
      }).success,
    ).toBe(false);
  });

  it('rejects a detectedAt in the future or older than 7 days', () => {
    const at = (offsetMs: number) =>
      reportFallSchema.safeParse({
        ...base,
        detectedAt: new Date(Date.now() + offsetMs).toISOString(),
      }).success;
    expect(at(60_000)).toBe(true);
    expect(at(10 * 60_000)).toBe(false);
    expect(at(-6 * 24 * 3600_000)).toBe(true);
    expect(at(-8 * 24 * 3600_000)).toBe(false);
  });
});

describe('sos_failed and the open filter', () => {
  it('accepts sos_failed without an SOS link and stores it as detected', () => {
    expect(
      reportFallSchema.safeParse({
        clientRequestId: REQUEST,
        detectedAt: RECENT,
        outcome: 'sos_failed',
      }).success,
    ).toBe(true);
    expect(
      reportFallSchema.safeParse({
        clientRequestId: REQUEST,
        detectedAt: RECENT,
        outcome: 'sos_failed',
        sosClientRequestId: SOS_REQUEST,
      }).success,
    ).toBe(false);
    expect(FALL_OUTCOME_STATUS.sos_failed).toBe('detected');
    expect(FALL_OPEN_STATUSES).toContain(FALL_OUTCOME_STATUS.sos_failed);
    expect(FALL_OPEN_STATUSES).toContain(FALL_OUTCOME_STATUS.sos_sent);
    expect(FALL_OPEN_STATUSES).not.toContain(FALL_OUTCOME_STATUS.confirmed_ok);
  });

  it('parses open=true and rejects other values', () => {
    expect(fallListQuerySchema.parse({ open: 'true' })).toMatchObject({
      open: 'true',
      limit: 20,
    });
    expect(fallListQuerySchema.safeParse({ open: 'yes' }).success).toBe(false);
  });
});
