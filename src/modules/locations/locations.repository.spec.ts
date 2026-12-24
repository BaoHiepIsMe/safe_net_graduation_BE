import { ConflictError } from '../../common/errors/app.error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { LocationsRepository } from './locations.repository';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const LOCATION_ID = '44444444-4444-4444-8444-444444444444';
const FAMILY_ID = '55555555-5555-4555-8555-555555555555';
const MEMBER_ID = '66666666-6666-4666-8666-666666666666';
const recordedAt = new Date('2026-08-24T04:00:00.000Z');
const dto = { latitude: 10.7, longitude: 106.6, recordedAt };
const history = {
  id: LOCATION_ID,
  latitude: new Prisma.Decimal(10.7),
  longitude: new Prisma.Decimal(106.6),
  accuracy: null,
  speed: null,
  heading: null,
  batteryLevel: null,
  recordedAt,
  createdAt: new Date(),
};

function setupTransaction(overrides: Record<string, unknown> = {}) {
  const tx = {
    device: {
      findFirst: jest.fn().mockResolvedValue({
        id: DEVICE_ID,
        isActive: true,
        isPrimaryTracking: true,
      }),
      update: jest.fn().mockResolvedValue({ id: DEVICE_ID }),
    },
    currentLocation: { findUnique: jest.fn().mockResolvedValue(null) },
    location: {
      create: jest.fn().mockResolvedValue(history),
      createManyAndReturn: jest.fn(),
    },
    familyMember: { findMany: jest.fn().mockResolvedValue([]) },
    userSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    locationShareViewer: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([{ user_id: USER_A }]),
    ...overrides,
  };
  const prisma = {
    $transaction: jest.fn((callback) => callback(tx)),
  } as unknown as PrismaService;
  return {
    tx,
    prisma,
    repository: new LocationsRepository(prisma, {
      evaluateCommittedLocation: () => Promise.resolve([]),
      evaluateBatch: () => Promise.resolve([]),
    } as any),
  };
}

describe('LocationsRepository', () => {
  it('updates the battery and its own timestamp for a fresh fix', async () => {
    const { tx, repository } = setupTransaction();
    await repository.ingest(USER_A, DEVICE_ID, { ...dto, batteryLevel: 75 });
    expect(tx.device.update.mock.calls[0][0].data).toMatchObject({
      batteryLevel: 75,
      batteryRecordedAt: dto.recordedAt,
    });
  });
  it('verifies actor ownership and active state inside the write transaction', async () => {
    const { tx, repository } = setupTransaction();
    await expect(
      repository.ingest(USER_A, DEVICE_ID, dto),
    ).resolves.toMatchObject({ outcome: 'stored', currentUpdated: true });
    expect(tx.device.findFirst).toHaveBeenCalledWith({
      where: { id: DEVICE_ID, userId: USER_A },
      select: {
        id: true,
        isActive: true,
        isPrimaryTracking: true,
        batteryRecordedAt: true,
      },
    });
    expect(tx.location.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: USER_A,
          deviceId: DEVICE_ID,
          recordedAt,
        }),
      }),
    );
  });

  it('denies foreign devices without writing history', async () => {
    const { tx, repository } = setupTransaction();
    tx.device.findFirst.mockResolvedValue(null);
    await expect(repository.ingest(USER_B, DEVICE_ID, dto)).resolves.toEqual({
      outcome: 'not_found',
    });
    expect(tx.location.create).not.toHaveBeenCalled();
  });

  it('denies inactive devices without reactivation', async () => {
    const { tx, repository } = setupTransaction();
    tx.device.findFirst.mockResolvedValue({ id: DEVICE_ID, isActive: false });
    await expect(repository.ingest(USER_A, DEVICE_ID, dto)).resolves.toEqual({
      outcome: 'inactive',
    });
    expect(tx.device.update).not.toHaveBeenCalled();
  });

  it('uses one atomic conditional upsert to prevent stale/concurrent regression', async () => {
    const { tx, repository } = setupTransaction();
    await repository.ingest(USER_A, DEVICE_ID, dto);
    const sql = tx.$queryRaw.mock.calls[0][0] as { strings: string[] };
    const text = sql.strings.join(' ');
    expect(text).toContain('ON CONFLICT ("user_id") DO UPDATE');
    expect(text).toContain(
      'EXCLUDED."recorded_at" > "current_locations"."recorded_at"',
    );
    expect(text).toContain(
      'EXCLUDED."location_id" > "current_locations"."location_id"',
    );
  });

  it('stores stale history but reports that current state was not replaced', async () => {
    const { tx, repository } = setupTransaction();
    tx.$queryRaw.mockResolvedValue([]);
    await expect(
      repository.ingest(USER_A, DEVICE_ID, dto),
    ).resolves.toMatchObject({ outcome: 'stored', currentUpdated: false });
    expect(tx.location.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    'keeps battery on stale history (batch %s, newer heartbeat %s)',
    async (batch, heartbeat) => {
      const { tx, repository } = setupTransaction();
      if (heartbeat)
        tx.device.findFirst.mockResolvedValue({
          id: DEVICE_ID,
          isActive: true,
          isPrimaryTracking: true,
          batteryRecordedAt: new Date(dto.recordedAt.getTime() + 1000),
        });
      else tx.$queryRaw.mockResolvedValue([]);
      const point = { ...dto, batteryLevel: 2 };
      if (batch) {
        tx.location.createManyAndReturn.mockImplementation(
          ({ data }: { data: object[] }) =>
            data.map((row) => ({ ...history, ...row })),
        );
        await repository.ingestBatch(USER_A, DEVICE_ID, { locations: [point] });
      } else {
        await repository.ingest(USER_A, DEVICE_ID, point);
      }
      expect(tx.device.update).toHaveBeenCalledTimes(1);
      expect(tx.device.update.mock.calls[0][0].data).not.toHaveProperty(
        'batteryLevel',
      );
    },
  );

  it('fans out to every accepted member of actively shared families of the sender', async () => {
    const { tx, repository } = setupTransaction();
    tx.userSetting.findUnique.mockResolvedValue({
      locationSharingEnabled: true,
      locationVisibility: 'all',
    });
    tx.familyMember.findMany
      .mockResolvedValueOnce([
        {
          id: 'sender-member',
          familyId: '55555555-5555-4555-8555-555555555555',
          isCareRecipient: false,
          locationSharingEnabled: true,
          profile: { dateOfBirth: new Date('1990-01-01T00:00:00.000Z') },
          family: { ownerUserId: USER_A },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'peer-member',
          userId: USER_B,
          familyId: '55555555-5555-4555-8555-555555555555',
          isHired: false,
          careScopes: [],
          family: { ownerUserId: USER_A },
        },
      ]);
    await expect(
      repository.ingest(USER_A, DEVICE_ID, dto),
    ).resolves.toMatchObject({ recipientUserIds: [USER_B] });
    expect(tx.familyMember.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          userId: USER_A,
          status: 'accepted',
          family: { status: 'active' },
        },
      }),
    );
    // D7: recipients follow the REST viewing rule, so their own sharing flag is not required.
    const recipientWhere = tx.familyMember.findMany.mock.calls[1][0].where;
    expect(recipientWhere).toMatchObject({
      status: 'accepted',
      family: { status: 'active' },
    });
    expect(recipientWhere).not.toHaveProperty('locationSharingEnabled');
  });

  it('still fans out a care recipient whose own sharing switches are off', async () => {
    const { tx, repository } = setupTransaction();
    tx.userSetting.findUnique.mockResolvedValue({
      locationSharingEnabled: false,
      locationVisibility: 'selected',
    });
    tx.familyMember.findMany
      .mockResolvedValueOnce([
        {
          id: 'grandma-member',
          familyId: '55555555-5555-4555-8555-555555555555',
          isCareRecipient: true,
          locationSharingEnabled: false,
          profile: { dateOfBirth: new Date('1950-01-01T00:00:00.000Z') },
          family: { ownerUserId: USER_B },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'son-member',
          userId: USER_B,
          familyId: '55555555-5555-4555-8555-555555555555',
          isHired: false,
          careScopes: [],
          family: { ownerUserId: USER_B },
        },
        {
          id: 'nurse-member',
          userId: 'nurse-user',
          familyId: '55555555-5555-4555-8555-555555555555',
          isHired: true,
          careScopes: [],
          family: { ownerUserId: USER_B },
        },
      ]);
    await expect(
      repository.ingest(USER_A, DEVICE_ID, dto),
    ).resolves.toMatchObject({ recipientUserIds: [USER_B] });
  });

  it('returns no family recipients when owner global/family sharing finds no relationship', async () => {
    const { tx, repository } = setupTransaction();
    tx.familyMember.findMany.mockResolvedValueOnce([]);
    await expect(
      repository.ingest(USER_A, DEVICE_ID, dto),
    ).resolves.toMatchObject({ recipientUserIds: [] });
    expect(tx.familyMember.findMany).toHaveBeenCalledTimes(1);
  });

  it('rejects the complete transaction when current projection persistence fails', async () => {
    const { tx, repository } = setupTransaction();
    tx.$queryRaw.mockRejectedValue(new Error('projection failed'));
    await expect(repository.ingest(USER_A, DEVICE_ID, dto)).rejects.toThrow(
      'projection failed',
    );
    expect(tx.location.create).toHaveBeenCalledTimes(1);
  });

  it('uses deterministic descending cursor history ordering scoped to the owner', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = { location: { findMany } } as unknown as PrismaService;
    await new LocationsRepository(prisma, {
      evaluateCommittedLocation: () => Promise.resolve([]),
    } as any).listHistory(
      USER_A,
      { limit: 20 },
      { recordedAt, id: LOCATION_ID },
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: USER_A }),
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: 21,
      }),
    );
    const where = findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty('recordedAt');
  });

  it('filters history to [from, to) and combines it with the cursor', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = { location: { findMany } } as unknown as PrismaService;
    const from = new Date('2026-08-24T00:00:00.000Z');
    const to = new Date('2026-08-25T00:00:00.000Z');
    await new LocationsRepository(prisma, {
      evaluateCommittedLocation: () => Promise.resolve([]),
    } as any).listHistory(
      USER_A,
      { limit: 20 },
      { recordedAt, id: LOCATION_ID },
      { from, to },
    );
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      userId: USER_A,
      recordedAt: { gte: from, lt: to },
      OR: expect.any(Array),
    });
    await new LocationsRepository(prisma, {
      evaluateCommittedLocation: () => Promise.resolve([]),
    } as any).listHistory(USER_A, { limit: 20 }, undefined, { from });
    expect(findMany.mock.calls[1][0].where.recordedAt).toEqual({ gte: from });
  });

  it('denies non-primary active devices without storing history', async () => {
    const { tx, repository } = setupTransaction();
    tx.device.findFirst.mockResolvedValue({
      id: DEVICE_ID,
      isActive: true,
      isPrimaryTracking: false,
    });
    await expect(repository.ingest(USER_A, DEVICE_ID, dto)).resolves.toEqual({
      outcome: 'not_primary',
    });
    expect(tx.location.create).not.toHaveBeenCalled();
  });

  it('skips current_locations projection for coarse (>50m) or teleport outlier fixes', async () => {
    const { tx, repository } = setupTransaction();
    await expect(
      repository.ingest(USER_A, DEVICE_ID, { ...dto, accuracy: 75 }),
    ).resolves.toMatchObject({ outcome: 'stored', currentUpdated: false });
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    tx.currentLocation.findUnique.mockResolvedValue({
      latitude: new Prisma.Decimal(10.7),
      longitude: new Prisma.Decimal(106.6),
      accuracy: 10,
      recordedAt: new Date(recordedAt.getTime() - 5000),
    });
    await expect(
      repository.ingest(USER_A, DEVICE_ID, {
        ...dto,
        latitude: 11.5, // ~90 km in 5s
        accuracy: 10,
      }),
    ).resolves.toMatchObject({ outcome: 'stored', currentUpdated: false });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('ingests batch chronologically and projects only the newest acceptable fix', async () => {
    const { tx, repository } = setupTransaction();
    const olderAt = new Date('2026-08-24T03:58:00.000Z');
    const newerAt = new Date('2026-08-24T04:00:00.000Z');
    tx.location.createManyAndReturn.mockImplementation(
      ({ data }: { data: object[] }) =>
        data.map((d) => ({ ...history, ...d })).reverse(),
    );
    const res = await repository.ingestBatch(USER_A, DEVICE_ID, {
      locations: [
        { ...dto, recordedAt: newerAt, speed: 5, heading: 90 },
        { ...dto, recordedAt: olderAt, speed: 3, heading: 45 },
      ],
    });
    expect(res).toMatchObject({
      outcome: 'stored',
      storedCount: 2,
      currentUpdated: true,
    });
    expect(tx.location.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ latestHistory: { recordedAt: newerAt } });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('finds the history target only for accepted members of active families', async () => {
    const findFirst = jest.fn().mockResolvedValueOnce({ userId: USER_B });
    const prisma = { familyMember: { findFirst } } as unknown as PrismaService;
    const repository = new LocationsRepository(prisma, {
      evaluateCommittedLocation: () => Promise.resolve([]),
    } as any);
    await expect(
      repository.findHistoryTarget(FAMILY_ID, MEMBER_ID),
    ).resolves.toEqual({ userId: USER_B });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: MEMBER_ID,
          familyId: FAMILY_ID,
          status: 'accepted',
          family: { status: 'active' },
        },
      }),
    );
    findFirst.mockResolvedValueOnce(null);
    await expect(
      repository.findHistoryTarget(FAMILY_ID, MEMBER_ID),
    ).resolves.toBeNull();
  });
});

it('acknowledges a lost GPS response without creating another point or projecting it twice', async () => {
  const { repository, tx } = setupTransaction();
  const keyed = { ...dto, clientLocationId: LOCATION_ID };
  let row: unknown = null;
  Object.assign(tx.location, {
    findUnique: jest.fn(() => row),
    findMany: jest.fn(() => (row ? [row] : [])),
  });
  tx.location.create.mockImplementation(
    ({ data }: { data: object }) => (row = { ...data, ...history }),
  );
  await repository.ingest(USER_A, DEVICE_ID, keyed);
  await expect(
    repository.ingest(USER_A, DEVICE_ID, keyed),
  ).resolves.toMatchObject({
    currentUpdated: false,
    history: { id: LOCATION_ID },
  });
  await expect(
    repository.ingestBatch(USER_A, DEVICE_ID, { locations: [keyed, keyed] }),
  ).resolves.toMatchObject({ acceptedForGeofence: [], currentUpdated: false });
  await expect(
    repository.ingest(USER_A, DEVICE_ID, { ...keyed, latitude: 1 }),
  ).rejects.toThrow(ConflictError);
  expect(tx.location.create).toHaveBeenCalledTimes(1);
});
