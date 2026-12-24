import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ErrorCode } from '../../../common/constants/error-codes';
import { ProfilesService } from '../profiles.service';
import { ProfilesRepository } from '../profiles.repository';
import { DobChangeRepository } from './dob-change.repository';
import { DobChangeService } from './dob-change.service';

const NOW = new Date('2026-12-05T02:00:00.000Z');
const utc = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const MINOR = utc('2010-05-01');
const ADULT = utc('2000-05-01');

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: 'req-1',
    userId: 'teen',
    status: 'pending',
    requestedDateOfBirth: ADULT,
    previousDateOfBirth: MINOR,
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    decidedAt: null,
    createdAt: NOW,
    user: { fullName: 'Bé Na' },
    decider: null,
    ...overrides,
  };
}

function setup(reviewers: string[] = ['mom']) {
  const repository = {
    reviewerIds: jest.fn().mockResolvedValue(reviewers),
    isReviewer: jest.fn((viewer: string) =>
      Promise.resolve(reviewers.includes(viewer)),
    ),
    submit: jest.fn().mockResolvedValue(request()),
    cancelOpen: jest.fn().mockResolvedValue(undefined),
    otherAdultsByFamily: jest
      .fn()
      .mockResolvedValue([{ familyId: 'f1', userIds: ['grandpa'] }]),
    findOpen: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockResolvedValue(request()),
    decide: jest.fn(),
    sharedFamily: jest.fn().mockResolvedValue({
      familyId: 'f1',
      memberId: 'm-teen',
      familyLabel: 'son',
      viewerMemberId: 'm-mom',
    }),
  };
  const kinLinks = {
    kinshipFor: jest.fn().mockResolvedValue(new Map([['m-teen', 'child']])),
  };
  const notifications = {
    processDobChangeRequest: jest.fn().mockResolvedValue([]),
    processDobChangeDecision: jest.fn().mockResolvedValue([]),
    notifyFamilyEvent: jest.fn().mockResolvedValue([]),
  };
  const service = new DobChangeService(
    repository as unknown as DobChangeRepository,
    notifications as any,
    kinLinks as any,
  );
  return { repository, notifications, service, kinLinks };
}

describe('DobChangeService.plan', () => {
  it('a minor always, an adult only crossing the 18-year line, needs a request', async () => {
    const { service } = setup();
    await expect(service.plan('teen', MINOR, MINOR, NOW)).resolves.toEqual({
      kind: 'none',
    });
    // Staying a minor still waits for a care manager.
    await expect(
      service.plan('teen', MINOR, utc('2010-06-01'), NOW),
    ).resolves.toEqual({ kind: 'request' });
    await expect(
      service.plan('dad', ADULT, utc('1980-02-02'), NOW),
    ).resolves.toEqual({ kind: 'apply', notifyAdults: false });
    await expect(service.plan('teen', MINOR, ADULT, NOW)).resolves.toEqual({
      kind: 'request',
    });
    // Clearing the date also makes a minor count as an adult.
    await expect(service.plan('teen', MINOR, null, NOW)).resolves.toEqual({
      kind: 'request',
    });
    await expect(service.plan('dad', ADULT, MINOR, NOW)).resolves.toEqual({
      kind: 'request',
    });
  });

  it('without a care manager it applies and tells the other adults', async () => {
    const { service } = setup([]);
    await expect(service.plan('owner', ADULT, MINOR, NOW)).resolves.toEqual({
      kind: 'apply',
      notifyAdults: true,
    });
  });
});

describe('DobChangeService.applied and submit', () => {
  it('a direct change cancels an open request and may tell the adults', async () => {
    const { service, repository, notifications } = setup([]);
    await service.applied(
      'owner',
      { kind: 'apply', notifyAdults: true },
      'Anh Ba',
      MINOR,
      NOW,
    );
    expect(repository.cancelOpen).toHaveBeenCalledWith('owner');
    expect(notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: 'f1',
        recipientUserIds: ['grandpa'],
        type: 'dob_changed',
      }),
    );

    notifications.notifyFamilyEvent.mockClear();
    await service.applied(
      'teen',
      { kind: 'apply', notifyAdults: false },
      'Na',
      MINOR,
      NOW,
    );
    expect(notifications.notifyFamilyEvent).not.toHaveBeenCalled();
  });

  it('a request expires in 7 days and a notification failure is swallowed', async () => {
    const { service, repository, notifications } = setup();
    notifications.processDobChangeRequest.mockRejectedValue(new Error('fcm'));
    await expect(
      service.submit('teen', MINOR, ADULT, NOW),
    ).resolves.toMatchObject({ id: 'req-1' });
    expect(repository.submit).toHaveBeenCalledWith({
      userId: 'teen',
      requested: ADULT,
      previous: MINOR,
      expiresAt: new Date(NOW.getTime() + 7 * 86_400_000),
    });
  });
});

describe('DobChangeService.get and decide', () => {
  it('the requester and reviewers may read it; others get 404', async () => {
    const { service } = setup(['mom']);
    await expect(service.get('teen', 'req-1', NOW)).resolves.toMatchObject({
      status: 'pending',
      canDecide: false,
      becomesAdult: true,
      requestedDateOfBirth: '2000-05-01',
    });
    await expect(service.get('mom', 'req-1', NOW)).resolves.toMatchObject({
      canDecide: true,
    });
    await expect(service.get('stranger', 'req-1', NOW)).rejects.toMatchObject({
      response: {
        error: { code: ErrorCode.PROFILE_CHANGE_REQUEST_NOT_FOUND },
      },
    });
  });

  it('a reviewer sees what the requester is to them; the requester does not', async () => {
    const { service, kinLinks, repository } = setup(['mom']);
    await expect(service.get('mom', 'req-1', NOW)).resolves.toMatchObject({
      relation: { kinship: 'child', familyLabel: 'son' },
    });
    expect(kinLinks.kinshipFor).toHaveBeenCalledWith('f1', 'm-mom');
    await expect(service.get('teen', 'req-1', NOW)).resolves.toMatchObject({
      relation: null,
    });

    kinLinks.kinshipFor.mockRejectedValueOnce(new Error('db'));
    await expect(service.get('mom', 'req-1', NOW)).resolves.toMatchObject({
      relation: null,
      canDecide: true,
    });

    repository.sharedFamily.mockResolvedValueOnce(null);
    await expect(service.get('mom', 'req-1', NOW)).resolves.toMatchObject({
      relation: null,
    });
  });

  it('an expired request reads as expired and cannot be decided', async () => {
    const { service, repository } = setup(['mom']);
    repository.findById.mockResolvedValue(
      request({ expiresAt: new Date(NOW.getTime() - 1) }),
    );
    await expect(service.get('mom', 'req-1', NOW)).resolves.toMatchObject({
      status: 'expired',
      canDecide: false,
    });

    repository.decide.mockResolvedValue({ outcome: 'closed' });
    await expect(
      service.decide('mom', 'req-1', true, NOW),
    ).rejects.toMatchObject({
      response: { error: { code: ErrorCode.PROFILE_CHANGE_REQUEST_CLOSED } },
    });
  });

  it('a decision tells the requester', async () => {
    const { service, repository, notifications } = setup(['mom']);
    repository.decide.mockResolvedValue({
      outcome: 'decided',
      request: request({
        status: 'approved',
        decidedAt: NOW,
        decider: { fullName: 'Mẹ' },
      }),
    });
    await expect(
      service.decide('mom', 'req-1', true, NOW),
    ).resolves.toMatchObject({ status: 'approved', decidedByName: 'Mẹ' });
    expect(repository.decide).toHaveBeenCalledWith(
      'req-1',
      'mom',
      true,
      NOW,
      undefined,
    );
    expect(notifications.processDobChangeDecision).toHaveBeenCalledWith(
      'req-1',
    );

    repository.decide.mockResolvedValue({ outcome: 'not_found' });
    await expect(
      service.decide('stranger', 'req-1', true, NOW),
    ).rejects.toMatchObject({
      response: {
        error: { code: ErrorCode.PROFILE_CHANGE_REQUEST_NOT_FOUND },
      },
    });
  });
});

describe('DobChangeRepository.decide', () => {
  function tx(options: {
    status?: string;
    reviewers?: string[];
    requested?: Date | null;
    uiMode?: string;
  }) {
    const profileUpdate = jest.fn().mockResolvedValue({});
    const requestUpdate = jest.fn(({ data }: any) =>
      Promise.resolve(request({ ...data })),
    );
    const db: any = {
      profileChangeRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'req-1',
          userId: 'teen',
          status: options.status ?? 'pending',
          expiresAt: new Date(NOW.getTime() + 1000),
          requestedDateOfBirth:
            options.requested === undefined ? ADULT : options.requested,
        }),
        update: requestUpdate,
      },
      familyMember: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ where }: any) =>
          Promise.resolve(
            where.canManageCare
              ? (options.reviewers ?? ['mom']).map((userId) => ({
                  userId,
                  isHired: false,
                  careScopes: [],
                  family: { ownerUserId: 'mom' },
                }))
              : [{ id: 'm-teen', familyId: 'f1' }],
          ),
        ),
      },
      profile: {
        update: profileUpdate,
        findUnique: jest
          .fn()
          .mockResolvedValue({ uiMode: options.uiMode ?? 'adult' }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((work: any) => work(db)),
    };
    return {
      repository: new DobChangeRepository(prisma),
      profileUpdate,
      requestUpdate,
    };
  }

  it('approval writes the new date of birth in the same transaction', async () => {
    const { repository, profileUpdate, requestUpdate } = tx({});
    const result = await repository.decide('req-1', 'mom', true, NOW);
    expect(result.outcome).toBe('decided');
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: 'teen' },
      data: { dateOfBirth: ADULT },
    });
    expect(requestUpdate.mock.calls[0][0].data).toMatchObject({
      status: 'approved',
      decidedBy: 'mom',
    });
  });

  it('approving an under-13 date switches to the kid UI', async () => {
    const { repository, profileUpdate } = tx({ requested: utc('2016-01-01') });
    await repository.decide('req-1', 'mom', true, NOW);
    expect(profileUpdate.mock.calls[0][0].data).toEqual({
      dateOfBirth: utc('2016-01-01'),
      uiMode: 'kid',
    });
  });

  it('approving 13 or older takes a kid out of the kid UI', async () => {
    const { repository, profileUpdate } = tx({
      requested: utc('2012-01-01'),
      uiMode: 'kid',
    });
    await repository.decide('req-1', 'mom', true, NOW);
    expect(profileUpdate.mock.calls[0][0].data).toEqual({
      dateOfBirth: utc('2012-01-01'),
      uiMode: 'adult',
    });
  });

  it('rejection keeps the profile; non-reviewers and closed requests are refused', async () => {
    const rejected = tx({});
    await rejected.repository.decide(
      'req-1',
      'mom',
      false,
      NOW,
      'Ngày sinh chưa chính xác',
    );
    expect(rejected.profileUpdate).not.toHaveBeenCalled();
    expect(rejected.requestUpdate.mock.calls[0][0].data).toMatchObject({
      rejectionReason: 'Ngày sinh chưa chính xác',
    });

    const stranger = tx({});
    await expect(
      stranger.repository.decide('req-1', 'stranger', true, NOW),
    ).resolves.toEqual({ outcome: 'not_found' });

    const closed = tx({ status: 'approved' });
    await expect(
      closed.repository.decide('req-1', 'mom', true, NOW),
    ).resolves.toEqual({ outcome: 'closed' });
    expect(closed.profileUpdate).not.toHaveBeenCalled();
  });
});

describe('ProfilesService with date-of-birth approval', () => {
  function profiles(plan: any) {
    const stored = {
      id: 'teen',
      fullName: 'Bé Na',
      avatarUrl: null,
      dateOfBirth: MINOR,
      gender: null,
      uiMode: 'adult',
      phoneNumber: null,
      accountStatus: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    };
    const repository = {
      managesFamily: jest.fn().mockResolvedValue(false),
      findProfileById: jest.fn().mockResolvedValue(stored),
      updateProfile: jest.fn((_id: string, dto: any) =>
        Promise.resolve({
          ...stored,
          ...dto,
          ...(dto.dateOfBirth ? { dateOfBirth: utc(dto.dateOfBirth) } : {}),
        }),
      ),
    };
    const dobChange = {
      plan: jest.fn().mockResolvedValue(plan),
      submit: jest.fn().mockResolvedValue(request()),
      applied: jest.fn().mockResolvedValue(undefined),
      pendingFor: jest
        .fn()
        .mockResolvedValue(plan.kind === 'request' ? request() : null),
      mapPending: jest.fn((r: any) =>
        r
          ? { id: r.id, dateOfBirth: '2000-05-01', expiresAt: r.expiresAt }
          : null,
      ),
    };
    const service = new ProfilesService(
      repository as unknown as ProfilesRepository,
      dobChange as unknown as DobChangeService,
    );
    return { service, repository, dobChange };
  }

  it('a deferred date keeps the old one, saves the other fields and shows the request', async () => {
    const { service, repository, dobChange } = profiles({ kind: 'request' });
    const result = await service.updateProfile('teen', {
      dateOfBirth: '2000-05-01',
      fullName: 'Na Nguyễn',
    });
    expect(repository.updateProfile).toHaveBeenCalledWith('teen', {
      fullName: 'Na Nguyễn',
    });
    expect(dobChange.submit).toHaveBeenCalledWith(
      'teen',
      MINOR,
      ADULT,
      expect.any(Date),
    );
    expect(result.dateOfBirth).toBe('2010-05-01');
    expect(result.pendingDateOfBirthChange).toMatchObject({
      id: 'req-1',
      dateOfBirth: '2000-05-01',
    });
  });

  it('a change that keeps the age group applies at once', async () => {
    const { service, repository, dobChange } = profiles({
      kind: 'apply',
      notifyAdults: false,
    });
    const result = await service.updateProfile('teen', {
      dateOfBirth: '2010-06-01',
    });
    expect(repository.updateProfile).toHaveBeenCalledWith('teen', {
      dateOfBirth: '2010-06-01',
    });
    expect(dobChange.applied).toHaveBeenCalled();
    expect(dobChange.submit).not.toHaveBeenCalled();
    expect(result.pendingDateOfBirthChange).toBeNull();
  });
});

describe('profile_change_requests migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261206110000_profile_change_requests',
      'migration.sql',
    ),
    'utf8',
  );

  it('creates a backend-only table with one open request per user', () => {
    expect(sql).toContain('CREATE TABLE "public"."profile_change_requests"');
    expect(sql).toContain(
      `CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled'))`,
    );
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "profile_change_requests_one_pending_key"[\s\S]*WHERE "status" = 'pending'/,
    );
    expect(sql).toContain(
      'ALTER TABLE "public"."profile_change_requests" FORCE ROW LEVEL SECURITY',
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE "public"."profile_change_requests" FROM anon, authenticated',
    );
    expect(sql).toContain('notifications_dob_change_source_check');
    expect(sql).not.toMatch(/DROP|DELETE\s+FROM|TRUNCATE/i);
  });
});
