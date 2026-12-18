import { ErrorCode } from '../../common/constants/error-codes';
import { PhoneAppLimitsService } from './phone-app-limits.service';
import { PhoneManagementRepository } from './phone-management.repository';

const MANAGER = '11111111-1111-4111-8111-111111111111';
const FAMILY = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const LIMIT = '44444444-4444-4444-8444-444444444444';
const PACKAGE = 'com.google.android.youtube';
const now = new Date('2030-01-01T00:00:00Z');

const limitRow = (overrides: Record<string, unknown> = {}) => ({
  id: LIMIT,
  familyId: FAMILY,
  memberId: MEMBER,
  appPackage: PACKAGE,
  appName: 'YouTube',
  dailyLimitMinutes: 60,
  lockAfter: new Date('1970-01-01T20:00:00.000Z'),
  isActive: true,
  createdAt: now,
  updatedAt: now,
  ...overrides,
});

describe('PhoneAppLimitsService', () => {
  const setup = () => {
    const repository = {
      listAppLimits: jest
        .fn()
        .mockResolvedValue({ outcome: 'listed', limits: [limitRow()] }),
      upsertAppLimit: jest
        .fn()
        .mockResolvedValue({ outcome: 'saved', limit: limitRow() }),
      deactivateAppLimit: jest
        .fn()
        .mockResolvedValue({ outcome: 'deactivated' }),
      listOwnAppLimits: jest.fn().mockResolvedValue([limitRow()]),
    };
    return {
      repository,
      service: new PhoneAppLimitsService(
        repository as unknown as PhoneManagementRepository,
      ),
    };
  };

  it('maps limits with HH:mm lock-after and no secrets', async () => {
    const { service } = setup();
    const [limit] = await service.listAppLimits(MANAGER, FAMILY, MEMBER);
    expect(limit).toEqual({
      id: LIMIT,
      familyId: FAMILY,
      memberId: MEMBER,
      appPackage: PACKAGE,
      appName: 'YouTube',
      dailyLimitMinutes: 60,
      lockAfter: '20:00',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  it('parses lock-after into a time and passes nulls through', async () => {
    const { service, repository } = setup();
    await service.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
      appName: 'YouTube',
      dailyLimitMinutes: null,
      lockAfter: '20:00',
    });
    expect(repository.upsertAppLimit).toHaveBeenCalledWith(
      MANAGER,
      FAMILY,
      MEMBER,
      PACKAGE,
      {
        appName: 'YouTube',
        dailyLimitMinutes: null,
        lockAfter: new Date('1970-01-01T20:00:00.000Z'),
      },
    );

    await service.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
      dailyLimitMinutes: 60,
      lockAfter: null,
    });
    expect(repository.upsertAppLimit).toHaveBeenLastCalledWith(
      MANAGER,
      FAMILY,
      MEMBER,
      PACKAGE,
      { appName: undefined, dailyLimitMinutes: 60, lockAfter: null },
    );
  });

  it('maps forbidden, too many and missing to stable error codes', async () => {
    const { service, repository } = setup();
    repository.listAppLimits.mockResolvedValue({ outcome: 'forbidden' });
    await expect(
      service.listAppLimits(MANAGER, FAMILY, MEMBER),
    ).rejects.toMatchObject({ code: ErrorCode.PHONE_RULE_ACCESS_DENIED });

    repository.upsertAppLimit.mockResolvedValue({ outcome: 'too_many' });
    await expect(
      service.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
        dailyLimitMinutes: 60,
        lockAfter: null,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.PHONE_RULE_INVALID_CONFIGURATION,
    });

    repository.deactivateAppLimit.mockResolvedValue({ outcome: 'not_found' });
    await expect(
      service.deactivateAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE),
    ).rejects.toMatchObject({ code: ErrorCode.PHONE_RULE_NOT_FOUND });
  });

  it("returns the child's own limits for the phone to enforce", async () => {
    const { service, repository } = setup();
    const limits = await service.listOwnAppLimits('child-user');
    expect(repository.listOwnAppLimits).toHaveBeenCalledWith('child-user');
    expect(limits[0]).toMatchObject({
      appPackage: PACKAGE,
      lockAfter: '20:00',
    });
  });
});
