import { PrismaService } from '../../infrastructure/database/prisma.service';
import { CamerasRepository } from './cameras.repository';

const MEMBER = '44444444-4444-4444-8444-444444444444';
const USER = '11111111-1111-4111-8111-111111111111';
const FAMILY = '22222222-2222-4222-8222-222222222222';
const CAMERA = '33333333-3333-4333-8333-333333333333';
const secret = 'rtsps://camera.example.invalid/live';

describe('CamerasRepository', () => {
  const setup = () => {
    const row = {
      id: CAMERA,
      familyId: FAMILY,
      name: 'Front door',
      locationLabel: 'Entrance',
      connectionUrl: secret,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const tx = {
      $queryRaw: jest.fn(),
      familyMember: {
        findFirst: jest.fn().mockResolvedValue({ id: USER }),
        count: jest.fn().mockResolvedValue(1),
      },
      camera: {
        create: jest.fn().mockResolvedValue(row),
        findFirst: jest.fn().mockResolvedValue({
          id: CAMERA,
          status: 'active',
          vendor: 'generic',
          fallDetectionEnabled: false,
          connectionStatus: null,
          monitoredMembers: [],
          floorZones: [],
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockResolvedValue(row),
      },
      cameraMonitoredMember: {
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
      familyMember: { findFirst: jest.fn() },
      camera: { findMany: jest.fn(), findFirst: jest.fn() },
    };
    return {
      row,
      tx,
      prisma,
      repository: new CamerasRepository(prisma as unknown as PrismaService),
    };
  };

  it('creates under server-scoped family and authenticated manager only', async () => {
    const { tx, repository } = setup();
    await repository.create(USER, FAMILY, {
      name: 'Front',
      connectionUrl: secret,
    });
    expect(tx.familyMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: USER,
          familyId: FAMILY,
          status: 'accepted',
          OR: [
            { canManageCare: true, isHired: false },
            { family: { ownerUserId: USER } },
          ],
        }),
      }),
    );
    expect(tx.camera.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          familyId: FAMILY,
          creatorUserId: USER,
        }),
      }),
    );
  });

  it('denies non-manager or foreign-family creation before writing', async () => {
    const { tx, repository } = setup();
    tx.familyMember.findFirst.mockResolvedValue(null);
    await expect(
      repository.create(USER, FAMILY, { name: 'Denied' }),
    ).resolves.toEqual({
      outcome: 'forbidden',
    });
    expect(tx.camera.create).not.toHaveBeenCalled();
  });

  it('scopes detail by both family and camera ID', async () => {
    const { prisma, repository } = setup();
    await repository.find(FAMILY, CAMERA);
    expect(prisma.camera.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: CAMERA, familyId: FAMILY } }),
    );
  });

  it('updates only explicit metadata and never connectivity or AI state', async () => {
    const { tx, repository } = setup();
    await repository.update(USER, FAMILY, CAMERA, {
      name: 'Renamed',
      connectionUrl: secret,
      isActive: false,
    });
    const data = tx.camera.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      name: 'Renamed',
      connectionUrl: secret,
      status: 'inactive',
    });
    expect(data).not.toHaveProperty('lastOnlineAt');
    expect(data).not.toHaveProperty('fallDetectionEnabled');
  });

  it('only gateway cameras take floor rectangles and changing the setting invalidates stale reports', async () => {
    const { tx, repository } = setup();
    const floorZones = [0, 5000, 10000, 10000];
    await expect(
      repository.update(USER, FAMILY, CAMERA, { floorZones }),
    ).resolves.toEqual({ outcome: 'invalid_configuration' });
    tx.camera.findFirst.mockResolvedValue({
      id: CAMERA,
      status: 'active',
      vendor: 'dahua',
      fallDetectionEnabled: true,
      familyAlertsEnabled: true,
      monitoredMembers: [{ memberId: MEMBER }],
      floorZones,
    });
    await repository.update(USER, FAMILY, CAMERA, { floorZones });
    await repository.update(USER, FAMILY, CAMERA, {
      familyAlertsEnabled: false,
    });
    await repository.update(USER, FAMILY, CAMERA, { floorZones: [] });
    const writes = tx.camera.update.mock.calls.map((call) => call[0].data);
    expect(writes[0]).toMatchObject({
      floorZones,
      floorConfigId: expect.any(String),
    });
    expect(writes[1].floorConfigId).not.toBe(writes[0].floorConfigId);
    expect(writes[2]).toMatchObject({ floorZones: [], floorConfigId: null });
  });

  it('deactivates a camera without removing watched members needed to review old alerts', async () => {
    const { tx, repository } = setup();
    tx.camera.findFirst.mockResolvedValue({
      id: CAMERA,
      status: 'active',
      vendor: 'dahua',
      fallDetectionEnabled: true,
      connectionStatus: 'online',
      monitoredMembers: [{ memberId: MEMBER }, { memberId: USER }],
      floorZones: [],
    });
    await expect(
      repository.deactivate(USER, FAMILY, CAMERA),
    ).resolves.toMatchObject({ outcome: 'updated' });
    expect(tx.camera.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'inactive' }),
      }),
    );
    expect(tx.cameraMonitoredMember.deleteMany).not.toHaveBeenCalled();
  });

  it('makes repeated deactivation idempotent', async () => {
    const { tx, repository } = setup();
    tx.camera.findFirst.mockResolvedValue({ id: CAMERA, status: 'inactive' });
    await expect(
      repository.deactivate(USER, FAMILY, CAMERA),
    ).resolves.toMatchObject({
      outcome: 'unchanged',
    });
    expect(tx.camera.update).not.toHaveBeenCalled();
  });

  it('performs no connection probe or outbound request', async () => {
    const originalFetch = global.fetch;
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as typeof fetch;
    try {
      const { repository } = setup();
      await repository.create(USER, FAMILY, {
        name: 'No SSRF',
        connectionUrl: secret,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  describe('gateway cameras', () => {
    const pairing = {
      deviceId: 'sn-0123456789abcdef',
      expiresAt: new Date('2030-01-01T00:30:00Z'),
    };

    it('stores the device id, pending state and watched members', async () => {
      const { tx, repository } = setup();
      await repository.create(
        USER,
        FAMILY,
        { name: 'Living room', vendor: 'dahua', memberIds: [MEMBER] },
        pairing,
      );
      expect(tx.familyMember.count).toHaveBeenCalledWith({
        where: { id: { in: [MEMBER] }, familyId: FAMILY, status: 'accepted' },
      });
      expect(tx.camera.create.mock.calls[0][0].data).toMatchObject({
        vendor: 'dahua',
        connectionUrl: null,
        registerDeviceId: pairing.deviceId,
        connectionStatus: 'pending',
        pairingExpiresAt: pairing.expiresAt,
        monitoredMembers: {
          createMany: { data: [{ memberId: MEMBER }] },
        },
      });
    });

    it('starts a new gateway camera with fall detection on', async () => {
      const { tx, repository } = setup();
      await repository.create(
        USER,
        FAMILY,
        { name: 'Living room', vendor: 'dahua', memberIds: [MEMBER] },
        pairing,
      );
      expect(tx.camera.create.mock.calls[0][0].data).toMatchObject({
        fallDetectionEnabled: true,
        vendor: 'dahua',
      });
    });

    it('keeps fall detection off for a camera that cannot run it', async () => {
      const { tx, repository } = setup();
      await repository.create(USER, FAMILY, {
        name: 'Stream only',
        connectionUrl: secret,
      });
      await repository.create(USER, FAMILY, {
        name: 'Not paired',
        vendor: 'dahua',
        memberIds: [MEMBER],
      });
      const calls = tx.camera.create.mock.calls;
      expect(calls[0][0].data.fallDetectionEnabled).toBe(false);
      expect(calls[1][0].data.fallDetectionEnabled).toBe(false);
    });

    it('refuses members that are not accepted in this family', async () => {
      const { tx, repository } = setup();
      tx.familyMember.count.mockResolvedValue(0);
      await expect(
        repository.create(
          USER,
          FAMILY,
          { name: 'Living room', vendor: 'dahua', memberIds: [MEMBER] },
          pairing,
        ),
      ).resolves.toEqual({ outcome: 'invalid_members' });
      expect(tx.camera.create).not.toHaveBeenCalled();
    });

    it('mutes a gateway camera without changing detection or its assignments', async () => {
      const { tx, repository } = setup();
      tx.camera.findFirst.mockResolvedValue({
        id: CAMERA,
        status: 'active',
        vendor: 'dahua',
        fallDetectionEnabled: true,
        monitoredMembers: [{ memberId: MEMBER }],
        floorZones: [],
      });
      await repository.update(USER, FAMILY, CAMERA, {
        familyAlertsEnabled: false,
      });
      const data = tx.camera.update.mock.calls[0][0].data;
      expect(data.familyAlertsEnabled).toBe(false);
      expect(data).not.toHaveProperty('fallDetectionEnabled');
      expect(tx.cameraMonitoredMember.deleteMany).not.toHaveBeenCalled();
    });

    it('turns fall detection on only for a gateway camera with members', async () => {
      const { tx, repository } = setup();
      await expect(
        repository.update(USER, FAMILY, CAMERA, { fallDetectionEnabled: true }),
      ).resolves.toEqual({ outcome: 'invalid_configuration' });

      tx.camera.findFirst.mockResolvedValue({
        id: CAMERA,
        status: 'active',
        vendor: 'dahua',
        fallDetectionEnabled: false,
        monitoredMembers: [],
        floorZones: [],
      });
      await expect(
        repository.update(USER, FAMILY, CAMERA, { fallDetectionEnabled: true }),
      ).resolves.toEqual({ outcome: 'invalid_configuration' });

      await repository.update(USER, FAMILY, CAMERA, {
        fallDetectionEnabled: true,
        memberIds: [MEMBER],
      });
      expect(tx.cameraMonitoredMember.deleteMany).toHaveBeenCalledWith({
        where: { cameraId: CAMERA },
      });
      expect(tx.cameraMonitoredMember.createMany).toHaveBeenCalledWith({
        data: [{ cameraId: CAMERA, memberId: MEMBER }],
      });
      expect(tx.camera.update.mock.calls[0][0].data).toMatchObject({
        fallDetectionEnabled: true,
      });
    });

    it('never lets a gateway camera take a stream URL', async () => {
      const { tx, repository } = setup();
      tx.camera.findFirst.mockResolvedValue({
        id: CAMERA,
        status: 'active',
        vendor: 'dahua',
        fallDetectionEnabled: false,
        monitoredMembers: [{ memberId: MEMBER }],
        floorZones: [],
      });
      await expect(
        repository.update(USER, FAMILY, CAMERA, { connectionUrl: secret }),
      ).resolves.toEqual({ outcome: 'invalid_configuration' });
    });

    it('ignores a connection report for an unknown or expired device id', async () => {
      const { tx, repository } = setup();
      tx.camera.findFirst.mockResolvedValue(null);
      const now = new Date('2030-01-01T00:00:00Z');
      await expect(
        repository.reportConnection(
          pairing.deviceId,
          { status: 'online' },
          now,
        ),
      ).resolves.toBeNull();
      const where = tx.camera.findFirst.mock.calls[0][0].where;
      expect(where).toMatchObject({
        registerDeviceId: pairing.deviceId,
        vendor: 'dahua',
        status: 'active',
        OR: [
          { connectionStatus: { in: ['online', 'offline'] } },
          { connectionStatus: 'pending', pairingExpiresAt: { gt: now } },
        ],
      });
      expect(tx.camera.update).not.toHaveBeenCalled();
    });

    it('marks the camera online and closes pairing', async () => {
      const { tx, repository } = setup();
      tx.camera.findFirst.mockResolvedValue({
        id: CAMERA,
        connectionStatus: 'pending',
      });
      tx.camera.update.mockResolvedValue({
        id: CAMERA,
        familyId: FAMILY,
        fallDetectionEnabled: false,
      });
      const now = new Date('2030-01-01T00:00:00Z');
      await expect(
        repository.reportConnection(
          pairing.deviceId,
          { status: 'online', model: 'DH-H4AE' },
          now,
        ),
      ).resolves.toMatchObject({ changed: true });
      expect(tx.camera.update.mock.calls[0][0].data).toMatchObject({
        connectionStatus: 'online',
        lastOnlineAt: now,
        pairingExpiresAt: null,
        model: 'DH-H4AE',
      });
    });
  });
});
