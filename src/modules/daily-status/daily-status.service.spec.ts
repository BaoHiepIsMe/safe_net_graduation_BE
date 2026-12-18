import { DailyStatusAiService } from './daily-status-ai.service';
import { ErrorCode } from '../../common/constants/error-codes';
import { DailyStatusRepository } from './daily-status.repository';
import { DailyStatusService } from './daily-status.service';

const REPORT = '11111111-1111-4111-8111-111111111111';
const FAMILY = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const SUBJECT = '44444444-4444-4444-8444-444444444444';
const MANAGER = '55555555-5555-4555-8555-555555555555';

const summary = {
  schemaVersion: 1 as const,
  availability: {
    location: 'available' as const,
    geofence: 'available' as const,
    sos: 'available' as const,
    reminders: 'available' as const,
    phoneUsage: 'available' as const,
  },
  location: { recordCount: 2, lastRecordedAt: '2026-09-01T10:00:00.000Z' },
  geofence: { enterCount: 1, exitCount: 0 },
  sos: { totalCount: 1, activeCount: 0, resolvedCount: 1, cancelledCount: 0 },
  reminders: {
    occurrenceCount: 2,
    notificationProcessedCount: 1,
    missedCount: 1,
  },
  phoneUsage: { totalUsageSeconds: 100, topApps: [] },
};

const report = (overrides: Record<string, unknown> = {}) => ({
  id: REPORT,
  familyId: FAMILY,
  memberId: MEMBER,
  subjectUserId: SUBJECT,
  reportDate: new Date('2026-09-01T00:00:00.000Z'),
  timezone: 'UTC',
  dayStart: new Date('2026-09-01T00:00:00.000Z'),
  dayEnd: new Date('2026-09-02T00:00:00.000Z'),
  schemaVersion: 1,
  summary,
  generatedAt: new Date('2026-09-02T01:00:00.000Z'),
  createdAt: new Date('2026-09-02T01:00:00.000Z'),
  subject: { id: SUBJECT, fullName: 'Subject', avatarUrl: null },
  family: { status: 'active', ownerUserId: MANAGER },
  member: {
    id: MEMBER,
    userId: SUBJECT,
    isCareRecipient: false,
    status: 'accepted',
    locationSharingEnabled: true,
    profile: {
      dateOfBirth: new Date('2018-01-01'),
      UserSetting: { locationSharingEnabled: true },
    },
  },
  ...overrides,
});

describe('DailyStatusService authorization and privacy', () => {
  const setup = () => {
    const repository = {
      generate: jest.fn(),
      peerSharesLocation: jest.fn().mockResolvedValue(false),
      currentPhoneLimit: jest.fn().mockResolvedValue(120),
      currentDay: jest.fn().mockResolvedValue(report({ isLive: true })),
      listOwn: jest.fn().mockResolvedValue([]),
      listMember: jest.fn().mockResolvedValue([]),
      findAccessReport: jest.fn().mockResolvedValue(report()),
      findCurrentMembership: jest.fn().mockResolvedValue({
        canManageCare: true,
        isHired: false,
        careScopes: [],
        family: { ownerUserId: MANAGER },
        locationSharingEnabled: true,
      }),
      findCurrentSubject: jest.fn().mockResolvedValue({
        id: MEMBER,
        userId: SUBJECT,
        isCareRecipient: false,
        profile: { dateOfBirth: new Date('2018-01-01') },
      }),
      countSosNotAuthorizedForViewer: jest.fn().mockResolvedValue(0),
    };
    return {
      repository,
      service: new DailyStatusService(
        repository as unknown as DailyStatusRepository,
      ),
    };
  };

  it('uses the saved limit, never today’s rule for an older report', async () => {
    const { repository, service } = setup();
    expect((await service.detail(SUBJECT, REPORT)).phoneUsageLimit).toBeNull();
    repository.findAccessReport.mockResolvedValue(
      report({
        summary: { ...summary, limitMinutes: 90, analysis: 'Đã tổng hợp' },
      }),
    );
    const result = await service.detail(SUBJECT, REPORT);
    expect(result.phoneUsageLimit).toMatchObject({
      dailyLimitMinutes: 90,
      basis: 'snapshot',
    });
    expect(result.analysis).toBe('Đã tổng hợp');
    expect(repository.currentPhoneLimit).not.toHaveBeenCalled();
  });

  it('only sends permitted aggregates for explicit analysis and rejects unauthorised viewers', async () => {
    const { repository } = setup();
    const summarize = jest.fn().mockResolvedValue('Nhận xét');
    const service = new DailyStatusService(
      repository as unknown as DailyStatusRepository,
      { summarize } as unknown as DailyStatusAiService,
    );
    await service.today(MANAGER, FAMILY, MEMBER, 'UTC');
    expect(summarize).not.toHaveBeenCalled();
    expect(
      (await service.analyzeToday(MANAGER, FAMILY, MEMBER, 'UTC')).analysis,
    ).toBe('Nhận xét');
    expect(summarize).toHaveBeenCalledWith({
      reminders: summary.reminders,
      usageSeconds: 100,
      limitMinutes: 120,
      live: true,
    });
    repository.findCurrentMembership.mockResolvedValue(null);
    await expect(
      service.analyzeToday(MANAGER, FAMILY, MEMBER, 'UTC'),
    ).rejects.toMatchObject({ code: ErrorCode.DAILY_STATUS_ACCESS_DENIED });
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it('generates and persists one analysis only on the first daily snapshot', async () => {
    const { repository } = setup();
    const saveAnalysis = jest.fn();
    const summarize = jest.fn().mockResolvedValue('Nhận xét');
    const service = new DailyStatusService(
      { ...repository, saveAnalysis } as unknown as DailyStatusRepository,
      { summarize } as unknown as DailyStatusAiService,
    );
    for (const outcome of ['created', 'reused']) {
      repository.generate.mockResolvedValue({ outcome, report: report() });
      await service.generate(FAMILY, MEMBER, '2026-09-01', 'UTC');
    }
    expect(saveAnalysis).toHaveBeenCalledWith(REPORT, summary, 'Nhận xét');
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it('reads today in Vietnam and attaches the current phone limit', async () => {
    const { service, repository } = setup();
    const now = new Date('2026-09-01T18:30:00.000Z');
    const result = await service.today(
      MANAGER,
      FAMILY,
      MEMBER,
      'Asia/Ho_Chi_Minh',
      now,
    );
    expect(repository.currentDay).toHaveBeenCalledWith(
      FAMILY,
      MEMBER,
      'Asia/Ho_Chi_Minh',
      '2026-09-02',
      new Date('2026-09-01T17:00:00.000Z'),
      now,
    );
    expect(result.isLive).toBe(true);
    expect(result.phoneUsageLimit).toMatchObject({
      dailyLimitMinutes: 120,
      basis: 'current',
    });
  });

  it('reads a peer manager report while honoring location sharing and adult phone privacy', async () => {
    const { repository, service } = setup();
    const member = {
      ...report().member,
      canManageCare: true,
      isHired: false,
      profile: { dateOfBirth: new Date('1980-01-01') },
    };
    repository.findCurrentSubject.mockResolvedValue(member);
    repository.currentDay.mockResolvedValue(report({ member, isLive: true }));
    repository.findAccessReport.mockResolvedValue(report({ member }));
    await service.memberHistory(MANAGER, FAMILY, MEMBER, { limit: 30 });
    expect(repository.listMember).toHaveBeenCalled();
    const live = await service.today(MANAGER, FAMILY, MEMBER, 'UTC');
    expect(live.reminderSummary).not.toBeNull();
    expect(live.phoneUsageSummary).toBeNull();
    expect(live.locationSummary).toBeNull();
    repository.peerSharesLocation.mockResolvedValue(true);
    expect(
      (await service.detail(MANAGER, REPORT)).locationSummary,
    ).not.toBeNull();
  });

  it('denies a former manager before reading current source data', async () => {
    const { service, repository } = setup();
    repository.findCurrentMembership.mockResolvedValue(null as any);
    await expect(
      service.today(MANAGER, FAMILY, MEMBER, 'UTC'),
    ).rejects.toMatchObject({
      code: ErrorCode.DAILY_STATUS_ACCESS_DENIED,
    });
    expect(repository.currentDay).not.toHaveBeenCalled();
  });

  it('does not expose current location or SOS beyond source permissions', async () => {
    const { service, repository } = setup();
    repository.findCurrentMembership.mockResolvedValue({
      canManageCare: true,
      isHired: false,
      careScopes: [],
      family: { ownerUserId: MANAGER },
      locationSharingEnabled: false,
    });
    repository.countSosNotAuthorizedForViewer.mockResolvedValue(1);
    const result = await service.today(MANAGER, FAMILY, MEMBER, 'UTC');
    expect(result.locationSummary).toBeNull();
    expect(result.geofenceSummary).toBeNull();
    expect(result.sosSummary).toBeNull();
    expect(result.dataAvailability.location).toBe('restricted');
  });

  it('does not include a phone limit for adults', async () => {
    const { service, repository } = setup();
    const adult = report();
    adult.member.profile.dateOfBirth = new Date('1960-01-01');
    adult.member.isCareRecipient = true;
    repository.currentDay.mockResolvedValue({ ...adult, isLive: true } as any);
    const result = await service.today(SUBJECT, FAMILY, MEMBER, 'UTC');
    expect(result.phoneUsageLimit).toBeNull();
    expect(repository.currentPhoneLimit).not.toHaveBeenCalled();
  });

  it('lets the subject read their immutable historical report after removal', async () => {
    const { repository, service } = setup();
    repository.findAccessReport.mockResolvedValue(
      report({
        family: { status: 'archived' },
        member: {
          ...report().member,
          status: 'removed',
          locationSharingEnabled: false,
        },
      }),
    );
    await expect(service.detail(SUBJECT, REPORT)).resolves.toMatchObject({
      locationSummary: { recordCount: 2 },
      sosSummary: { totalCount: 1 },
    });
    expect(repository.findCurrentMembership).not.toHaveBeenCalled();
  });

  it('shows location parts to a manager even when the care recipient turned sharing off', async () => {
    const { repository, service } = setup();
    repository.findAccessReport.mockResolvedValue(
      report({
        member: {
          ...report().member,
          locationSharingEnabled: false,
        },
      }),
    );
    repository.countSosNotAuthorizedForViewer.mockResolvedValue(1);
    await expect(service.detail(MANAGER, REPORT)).resolves.toMatchObject({
      dataAvailability: {
        location: 'available',
        geofence: 'available',
        sos: 'restricted',
        reminders: 'available',
        phoneUsage: 'available',
      },
      sosSummary: null,
      reminderSummary: { occurrenceCount: 2 },
      phoneUsageSummary: { totalUsageSeconds: 100 },
    });
  });

  it.each([
    [false, 'accepted'],
    [true, 'removed'],
    [true, 'pending'],
    [true, 'rejected'],
  ])(
    'denies a viewer (canManageCare=%s) with %s relationship',
    async (canManageCare, status) => {
      const { repository, service } = setup();
      repository.findCurrentMembership.mockResolvedValue(
        status === 'accepted'
          ? { canManageCare, isHired: false, locationSharingEnabled: true }
          : null,
      );
      await expect(service.detail(MANAGER, REPORT)).rejects.toMatchObject({
        code: ErrorCode.DAILY_STATUS_ACCESS_DENIED,
      });
    },
  );

  it('requires current manager authorization for member history', async () => {
    const { repository, service } = setup();
    repository.findCurrentMembership.mockResolvedValue({
      canManageCare: false,
      isHired: false,
    });
    await expect(
      service.memberHistory(MANAGER, FAMILY, MEMBER, { limit: 30 }),
    ).rejects.toMatchObject({ code: ErrorCode.DAILY_STATUS_ACCESS_DENIED });
  });

  it('hides phoneUsage for an adult care recipient and denies hired caregivers outside care scope', async () => {
    const { repository, service } = setup();
    repository.findAccessReport.mockResolvedValue(
      report({
        member: {
          ...report().member,
          isCareRecipient: true,
          profile: {
            dateOfBirth: new Date('1950-01-01'),
            UserSetting: { locationSharingEnabled: true },
          },
        },
      }),
    );
    const elderDetail = await service.detail(MANAGER, REPORT);
    expect(elderDetail.phoneUsageSummary).toBeNull();
    // Stored as available while they were a minor: now denied.
    expect(elderDetail.dataAvailability.phoneUsage).toBe('restricted');

    repository.findAccessReport.mockResolvedValue(
      report({
        summary: {
          ...summary,
          availability: {
            ...summary.availability,
            phoneUsage: 'not_applicable',
          },
        },
        member: {
          ...report().member,
          isCareRecipient: true,
          profile: {
            dateOfBirth: new Date('1950-01-01'),
            UserSetting: { locationSharingEnabled: true },
          },
        },
      }),
    );
    const adultDetail = await service.detail(MANAGER, REPORT);
    expect(adultDetail.phoneUsageSummary).toBeNull();
    expect(adultDetail.dataAvailability.phoneUsage).toBe('not_applicable');

    repository.findCurrentMembership.mockResolvedValue({
      canManageCare: true,
      isHired: true,
      careScopes: [],
      family: { ownerUserId: '99999999-9999-4999-8999-999999999999' },
      locationSharingEnabled: true,
    });
    await expect(service.detail(MANAGER, REPORT)).rejects.toMatchObject({
      code: ErrorCode.DAILY_STATUS_ACCESS_DENIED,
    });
  });

  it('returns only minimized overview data in history', async () => {
    const { repository, service } = setup();
    repository.listOwn.mockResolvedValue([report()]);
    const result = await service.ownHistory(SUBJECT, { limit: 30 });
    expect(result.data[0]).toEqual(
      expect.objectContaining({ id: REPORT, reportDate: '2026-09-01' }),
    );
    expect(result.data[0]).not.toHaveProperty('summary');
    expect(result.data[0]).not.toHaveProperty('locationSummary');
  });

  it('maps malformed stored JSON to a safe internal error', async () => {
    const { repository, service } = setup();
    repository.findAccessReport.mockResolvedValue(report({ summary: {} }));
    await expect(service.detail(SUBJECT, REPORT)).rejects.toMatchObject({
      code: ErrorCode.INTERNAL_SERVER_ERROR,
    });
  });
});
