import { PrismaService } from '../../infrastructure/database/prisma.service';
import { PHONE_APP_LIMIT_MAX } from './phone-management.constants';
import { PhoneManagementRepository } from './phone-management.repository';

const MANAGER = '11111111-1111-4111-8111-111111111111';
const CHILD = '22222222-2222-4222-8222-222222222222';
const FAMILY = '33333333-3333-4333-8333-333333333333';
const MEMBER = '44444444-4444-4444-8444-444444444444';
const LIMIT = '55555555-5555-4555-8555-555555555555';
const PACKAGE = 'com.google.android.youtube';
const now = new Date('2030-01-01T00:00:00Z');

const managerRow = {
  id: MANAGER,
  userId: 'manager-user',
  canManageCare: true,
  isHired: false,
  careScopes: [],
  family: { ownerUserId: 'manager-user' },
};
const childRow = {
  id: MEMBER,
  userId: CHILD,
  profile: { dateOfBirth: new Date('2016-01-01T00:00:00Z') },
};

describe('PhoneManagementRepository app limits', () => {
  const setup = () => {
    const limit = {
      id: LIMIT,
      familyId: FAMILY,
      memberId: MEMBER,
      appPackage: PACKAGE,
      appName: 'YouTube',
      dailyLimitMinutes: 60,
      lockAfter: null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const tx = {
      $queryRaw: jest.fn(),
      familyMember: { findFirst: jest.fn() },
      phoneAppLimit: {
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue(limit),
        update: jest.fn().mockResolvedValue(limit),
      },
    };
    const prisma = {
      $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
      familyMember: { findFirst: jest.fn() },
      phoneAppLimit: {
        findMany: jest.fn().mockResolvedValue([limit]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const allowManager = (client: { familyMember: { findFirst: jest.Mock } }) =>
      client.familyMember.findFirst
        .mockResolvedValueOnce(managerRow)
        .mockResolvedValueOnce(childRow);
    return {
      limit,
      tx,
      prisma,
      allowManager,
      repository: new PhoneManagementRepository(
        prisma as unknown as PrismaService,
      ),
    };
  };

  it('creates a limit for a managed minor', async () => {
    const { tx, repository, allowManager } = setup();
    allowManager(tx);
    await expect(
      repository.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
        appName: 'YouTube',
        dailyLimitMinutes: 60,
        lockAfter: null,
      }),
    ).resolves.toMatchObject({ outcome: 'saved' });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.phoneAppLimit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          familyId: FAMILY,
          memberId: MEMBER,
          appPackage: PACKAGE,
          creatorUserId: MANAGER,
          dailyLimitMinutes: 60,
          isActive: true,
        }),
      }),
    );
  });

  it('replaces and revives the existing limit for the same app', async () => {
    const { tx, repository, allowManager } = setup();
    allowManager(tx);
    tx.phoneAppLimit.findUnique.mockResolvedValue({
      id: LIMIT,
      isActive: false,
    });
    const lockAfter = new Date('1970-01-01T20:00:00.000Z');
    await repository.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
      dailyLimitMinutes: null,
      lockAfter,
    });
    expect(tx.phoneAppLimit.create).not.toHaveBeenCalled();
    expect(tx.phoneAppLimit.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: LIMIT },
        data: expect.objectContaining({
          dailyLimitMinutes: null,
          lockAfter,
          isActive: true,
        }),
      }),
    );
    const data = tx.phoneAppLimit.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('appName');
  });

  it(`refuses a new app past ${PHONE_APP_LIMIT_MAX} active limits`, async () => {
    const { tx, repository, allowManager } = setup();
    allowManager(tx);
    tx.phoneAppLimit.count.mockResolvedValue(PHONE_APP_LIMIT_MAX);
    await expect(
      repository.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
        dailyLimitMinutes: 30,
        lockAfter: null,
      }),
    ).resolves.toEqual({ outcome: 'too_many' });
    expect(tx.phoneAppLimit.create).not.toHaveBeenCalled();
  });

  it('refuses non-managers and adult targets', async () => {
    const { tx, prisma, repository } = setup();
    tx.familyMember.findFirst.mockResolvedValue(null);
    await expect(
      repository.upsertAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE, {
        dailyLimitMinutes: 30,
        lockAfter: null,
      }),
    ).resolves.toEqual({ outcome: 'forbidden' });
    expect(tx.phoneAppLimit.create).not.toHaveBeenCalled();

    prisma.familyMember.findFirst
      .mockResolvedValueOnce(managerRow)
      .mockResolvedValueOnce({
        ...childRow,
        profile: { dateOfBirth: new Date('1990-01-01T00:00:00Z') },
      });
    await expect(
      repository.listAppLimits(MANAGER, FAMILY, MEMBER),
    ).resolves.toEqual({ outcome: 'forbidden' });
    expect(prisma.phoneAppLimit.findMany).not.toHaveBeenCalled();
  });

  it('lists only active limits of the managed child', async () => {
    const { prisma, repository, allowManager, limit } = setup();
    allowManager(prisma);
    await expect(
      repository.listAppLimits(MANAGER, FAMILY, MEMBER),
    ).resolves.toEqual({ outcome: 'listed', limits: [limit] });
    expect(prisma.phoneAppLimit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { familyId: FAMILY, memberId: MEMBER, isActive: true },
      }),
    );
  });

  it('soft-deactivates a limit and reports a missing one', async () => {
    const { prisma, repository, allowManager } = setup();
    allowManager(prisma);
    await expect(
      repository.deactivateAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE),
    ).resolves.toEqual({ outcome: 'deactivated' });
    expect(prisma.phoneAppLimit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isActive: false }),
      }),
    );

    allowManager(prisma);
    prisma.phoneAppLimit.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      repository.deactivateAppLimit(MANAGER, FAMILY, MEMBER, PACKAGE),
    ).resolves.toEqual({ outcome: 'not_found' });
  });

  it('gives the child only active limits from accepted, active families', async () => {
    const { prisma, repository } = setup();
    await repository.listOwnAppLimits(CHILD);
    expect(prisma.phoneAppLimit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          member: {
            userId: CHILD,
            profile: { dateOfBirth: { gt: expect.any(Date) } },
            status: 'accepted',
            family: { status: 'active' },
          },
        },
      }),
    );
  });
});
