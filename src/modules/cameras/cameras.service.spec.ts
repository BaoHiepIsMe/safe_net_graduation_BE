import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../../common/constants/error-codes';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { randomBytes } from 'node:crypto';
import { sealCameraLogin } from './camera-credentials.util';
import { verifyCameraViewToken } from './camera-view-token';
import { CamerasRepository } from './cameras.repository';
import { CamerasService } from './cameras.service';

const USER = '11111111-1111-4111-8111-111111111111';
const FAMILY = '22222222-2222-4222-8222-222222222222';
const CAMERA = '33333333-3333-4333-8333-333333333333';
const secret = 'rtsps://camera.example.invalid/live';
const now = new Date('2030-01-01T00:00:00Z');
const MEMBER = '44444444-4444-4444-8444-444444444444';
const SERVICE_TOKEN = 's'.repeat(40);
const VIEW_SECRET = 'v'.repeat(40);
const row = (overrides: Record<string, unknown> = {}) => ({
  id: CAMERA,
  familyId: FAMILY,
  name: 'Front door',
  locationLabel: 'Entrance',
  connectionUrl: secret,
  status: 'active',
  vendor: 'generic',
  fallDetectionEnabled: false,
  registerDeviceId: null,
  connectionStatus: null,
  pairingExpiresAt: null,
  gatewayUsername: null,
  lastOnlineAt: null,
  model: null,
  monitoredMembers: [] as Array<{ memberId: string }>,
  createdAt: now,
  updatedAt: now,
  ...overrides,
});
const gatewayRow = (overrides: Record<string, unknown> = {}) =>
  row({
    connectionUrl: null,
    vendor: 'dahua',
    registerDeviceId: 'sn-0123456789abcdef',
    connectionStatus: 'pending',
    pairingExpiresAt: new Date(Date.now() + 60_000),
    monitoredMembers: [{ memberId: MEMBER }],
    ...overrides,
  });
const CREDENTIAL_KEY = randomBytes(32);
const cameraConfig: Record<string, unknown> = {
  'cameras.credentialKey': CREDENTIAL_KEY.toString('base64'),
  'cameras.gatewayHost': 'cam.example.invalid',
  'cameras.gatewayRegisterPort': 7000,
  'cameras.mediaBaseUrl': 'https://media.example.invalid/',
  'cameras.serviceToken': SERVICE_TOKEN,
  'cameras.viewTokenSecret': VIEW_SECRET,
};

describe('CamerasService', () => {
  const setup = () => {
    const repository = {
      getFamilyAccess: jest.fn().mockResolvedValue({
        id: USER,
        userId: USER,
        canManageCare: true,
        isHired: false,
        profile: { dateOfBirth: new Date('1985-01-01') },
        family: { ownerUserId: USER },
      }),
      create: jest
        .fn()
        .mockResolvedValue({ outcome: 'created', camera: row() }),
      list: jest.fn().mockResolvedValue([row()]),
      find: jest.fn().mockResolvedValue(row()),
      update: jest
        .fn()
        .mockResolvedValue({ outcome: 'updated', camera: row() }),
      deactivate: jest.fn().mockResolvedValue({
        outcome: 'updated',
        camera: row({ status: 'inactive' }),
      }),
      memberUserIds: jest.fn().mockResolvedValue([USER, 'member-2']),
      restartPairing: jest
        .fn()
        .mockResolvedValue({ outcome: 'updated', camera: gatewayRow() }),
      listRegistrations: jest.fn().mockResolvedValue([]),
      saveLogin: jest.fn().mockResolvedValue({ outcome: 'saved' }),
      reportConnection: jest.fn().mockResolvedValue(null),
      findStreamable: jest
        .fn()
        .mockResolvedValue({ id: CAMERA, familyId: FAMILY }),
    };
    const realtime = { emitToUser: jest.fn() };
    const values = { ...cameraConfig };
    const config = { get: jest.fn((key: string) => values[key]) };
    return {
      repository,
      realtime,
      values,
      service: new CamerasService(
        repository as unknown as CamerasRepository,
        realtime as unknown as RealtimeGateway,
        config as unknown as ConfigService,
      ),
    };
  };

  it('tells every family member after a camera changes, with ids only', async () => {
    const { realtime, service } = setup();
    await service.deactivate(USER, FAMILY, CAMERA);
    expect(realtime.emitToUser.mock.calls).toEqual([
      [USER, 'camera.updated', { familyId: FAMILY, cameraId: CAMERA }],
      ['member-2', 'camera.updated', { familyId: FAMILY, cameraId: CAMERA }],
    ]);
  });

  it('a failed delivery does not fail the committed change', async () => {
    const { repository, realtime, service } = setup();
    repository.memberUserIds.mockRejectedValue(new Error('db down'));
    await expect(
      service.update(USER, FAMILY, CAMERA, { name: 'Gate' }),
    ).resolves.toMatchObject({ id: CAMERA });
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('returns safe metadata and only a connection-presence flag after create', async () => {
    const { service } = setup();
    const result = await service.create(USER, FAMILY, {
      name: 'Front door',
      connectionUrl: secret,
    });
    expect(result).toMatchObject({
      id: CAMERA,
      hasConnectionConfiguration: true,
      connectivityStatus: 'unknown',
    });
    expect(result).not.toHaveProperty('connectionUrl');
    expect(result).toMatchObject({ vendor: 'generic', pairing: null });
  });

  it('allows accepted non-hired adults (including elders) to read active safe metadata', async () => {
    const { repository, service } = setup();
    repository.getFamilyAccess.mockResolvedValue({
      id: USER,
      userId: USER,
      canManageCare: false,
      isHired: false,
      profile: { dateOfBirth: new Date('1950-01-01') },
      family: { ownerUserId: '99999999-9999-4999-8999-999999999999' },
    });
    await expect(
      service.list(USER, FAMILY, { limit: 20, active: 'true' }),
    ).resolves.toMatchObject({
      data: [expect.objectContaining({ id: CAMERA })],
    });
    await expect(service.detail(USER, FAMILY, CAMERA)).resolves.toMatchObject({
      id: CAMERA,
    });
  });

  it.each([
    [
      'minor (<18)',
      {
        id: USER,
        userId: USER,
        canManageCare: false,
        isHired: false,
        profile: { dateOfBirth: new Date('2015-01-01') },
      },
    ],
    [
      'hired caregiver',
      {
        id: USER,
        userId: USER,
        canManageCare: true,
        isHired: true,
        profile: { dateOfBirth: new Date('1990-01-01') },
      },
    ],
  ])(
    'denies %s metadata access conservatively',
    async (_label, accessRecord) => {
      const { repository, service } = setup();
      repository.getFamilyAccess.mockResolvedValue(accessRecord);
      await expect(
        service.list(USER, FAMILY, { limit: 20, active: 'true' }),
      ).rejects.toMatchObject({ code: ErrorCode.CAMERA_ACCESS_DENIED });
    },
  );

  it('denies unrelated membership', async () => {
    const { repository, service } = setup();
    repository.getFamilyAccess.mockResolvedValue(null);
    await expect(
      service.list(USER, FAMILY, { limit: 20, active: 'true' }),
    ).rejects.toMatchObject({ code: ErrorCode.CAMERA_ACCESS_DENIED });
  });

  it('prevents non-admin adults from listing inactive configuration or mutating', async () => {
    const { repository, service } = setup();
    repository.getFamilyAccess.mockResolvedValue({
      id: USER,
      userId: USER,
      canManageCare: false,
      isHired: false,
      profile: { dateOfBirth: new Date('1990-01-01') },
      family: { ownerUserId: '99999999-9999-4999-8999-999999999999' },
    });
    await expect(
      service.list(USER, FAMILY, { limit: 20, active: 'all' }),
    ).rejects.toMatchObject({ code: ErrorCode.CAMERA_ACCESS_DENIED });
    repository.update.mockResolvedValue({ outcome: 'forbidden' });
    await expect(
      service.update(USER, FAMILY, CAMERA, { name: 'No' }),
    ).rejects.toMatchObject({ code: ErrorCode.CAMERA_ACCESS_DENIED });
  });

  it('hides a foreign-family camera through the scoped not-found contract', async () => {
    const { repository, service } = setup();
    repository.find.mockResolvedValue(null);
    await expect(service.detail(USER, FAMILY, CAMERA)).rejects.toMatchObject({
      code: ErrorCode.CAMERA_NOT_FOUND,
    });
    repository.update.mockResolvedValue({ outcome: 'not_found' });
    await expect(
      service.update(USER, FAMILY, CAMERA, { name: 'No' }),
    ).rejects.toMatchObject({ code: ErrorCode.CAMERA_NOT_FOUND });
  });

  it('deactivates without returning or deleting the camera', async () => {
    const { repository, service } = setup();
    await expect(
      service.deactivate(USER, FAMILY, CAMERA),
    ).resolves.toBeUndefined();
    expect(repository.deactivate).toHaveBeenCalledWith(USER, FAMILY, CAMERA);
  });

  it('never echoes a connection secret in mapped update output', async () => {
    const { service } = setup();
    const result = await service.update(USER, FAMILY, CAMERA, {
      connectionUrl: secret,
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.hasConnectionConfiguration).toBe(true);
  });

  describe('gateway cameras', () => {
    it.each([
      ['gateway_down', 'offline'],
      ['camera_offline', 'offline'],
      ['ai_down', 'online'],
      ['protecting', 'online'],
    ])(
      'maps %s without confusing stream and AI health',
      async (monitoringStatus, connectivityStatus) => {
        const { repository, service } = setup();
        repository.find.mockResolvedValue(
          gatewayRow({
            connectionStatus: 'online',
            monitoringStatus,
            fallDetectionEnabled: true,
          }),
        );
        await expect(
          service.detail(USER, FAMILY, CAMERA),
        ).resolves.toMatchObject({ monitoringStatus, connectivityStatus });
      },
    );
    it('issues a device id and returns pairing details to the admin', async () => {
      const { repository, service } = setup();
      repository.create.mockImplementation(
        (_u: string, _f: string, _dto: unknown, pairing: any) =>
          Promise.resolve({
            outcome: 'created',
            camera: gatewayRow({
              registerDeviceId: pairing.deviceId,
              pairingExpiresAt: pairing.expiresAt,
            }),
          }),
      );
      const result = await service.create(USER, FAMILY, {
        name: 'Living room',
        vendor: 'dahua',
        memberIds: [MEMBER],
      });
      const pairing = repository.create.mock.calls[0][3];
      expect(pairing.deviceId).toMatch(/^sn-[0-9a-f]{16}$/);
      expect(result).toMatchObject({
        vendor: 'dahua',
        connectivityStatus: 'pending',
        monitoredMemberIds: [MEMBER],
        hasConnectionConfiguration: true,
        pairing: {
          deviceId: pairing.deviceId,
          gatewayHost: 'cam.example.invalid',
          gatewayPort: 7000,
        },
      });
      expect(result).not.toHaveProperty('serialNumber');
    });

    it('refuses to pair when no gateway is configured', async () => {
      const { repository, service, values } = setup();
      values['cameras.gatewayHost'] = '';
      await expect(
        service.create(USER, FAMILY, {
          name: 'Living room',
          vendor: 'dahua',
          memberIds: [MEMBER],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.DEPENDENCY_UNAVAILABLE });
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('rejects members outside the family', async () => {
      const { repository, service } = setup();
      repository.create.mockResolvedValue({ outcome: 'invalid_members' });
      await expect(
        service.create(USER, FAMILY, {
          name: 'Living room',
          vendor: 'dahua',
          memberIds: [MEMBER],
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMERA_INVALID_CONFIGURATION,
      });
    });

    it('hides pairing details from non-admins and once expired', async () => {
      const { repository, service } = setup();
      repository.find.mockResolvedValue(gatewayRow());
      repository.getFamilyAccess.mockResolvedValue({
        id: USER,
        userId: USER,
        canManageCare: false,
        isHired: false,
        profile: { dateOfBirth: new Date('1980-01-01') },
        family: { ownerUserId: '99999999-9999-4999-8999-999999999999' },
      });
      await expect(service.detail(USER, FAMILY, CAMERA)).resolves.toMatchObject(
        { connectivityStatus: 'pending', pairing: null },
      );

      repository.getFamilyAccess.mockResolvedValue({
        id: USER,
        userId: USER,
        canManageCare: true,
        isHired: false,
        profile: { dateOfBirth: new Date('1980-01-01') },
        family: { ownerUserId: USER },
      });
      repository.find.mockResolvedValue(
        gatewayRow({ pairingExpiresAt: new Date(Date.now() - 1000) }),
      );
      await expect(service.detail(USER, FAMILY, CAMERA)).resolves.toMatchObject(
        {
          connectivityStatus: 'pairing_expired',
          pairing: null,
        },
      );
    });

    it('explains why fall detection cannot be turned on', async () => {
      const { repository, service } = setup();
      repository.update.mockResolvedValue({
        outcome: 'invalid_configuration',
      });
      await expect(
        service.update(USER, FAMILY, CAMERA, { fallDetectionEnabled: true }),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMERA_INVALID_CONFIGURATION,
      });
    });

    it('signs a view token for the caller and this camera only', async () => {
      const { repository, service } = setup();
      repository.find.mockResolvedValue(
        gatewayRow({ connectionStatus: 'online' }),
      );
      const result = await service.createViewToken(USER, FAMILY, CAMERA);
      expect(result.streamUrl).toBe(
        `https://media.example.invalid/${CAMERA}/index.m3u8`,
      );
      expect(verifyCameraViewToken(result.token, VIEW_SECRET)).toMatchObject({
        cameraId: CAMERA,
        familyId: FAMILY,
        userId: USER,
      });
      expect(verifyCameraViewToken(result.token, 'x'.repeat(40))).toBeNull();
    });

    it('gives no view token for a generic camera', async () => {
      const { service } = setup();
      await expect(
        service.createViewToken(USER, FAMILY, CAMERA),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMERA_INVALID_CONFIGURATION,
      });
    });

    it('tells the family when the gateway reports a new connection state', async () => {
      const { repository, realtime, service } = setup();
      repository.reportConnection.mockResolvedValue({
        camera: { id: CAMERA, familyId: FAMILY, fallDetectionEnabled: true },
        changed: true,
      });
      await expect(
        service.reportConnection('sn-0123456789abcdef', { status: 'online' }),
      ).resolves.toEqual({
        cameraId: CAMERA,
        streamPath: CAMERA,
        fallDetectionEnabled: true,
      });
      expect(realtime.emitToUser).toHaveBeenCalledWith(USER, 'camera.updated', {
        familyId: FAMILY,
        cameraId: CAMERA,
      });
    });

    it('rejects an unknown or expired device id', async () => {
      const { service } = setup();
      await expect(
        service.reportConnection('sn-unknown00', { status: 'online' }),
      ).rejects.toMatchObject({ code: ErrorCode.CAMERA_NOT_FOUND });
    });
  });

  describe('media server authorization', () => {
    const read = (token: string, path = CAMERA) => ({
      user: '',
      password: '',
      token,
      action: 'read',
      path,
      query: '',
    });

    it('lets the gateway publish with the service token only', async () => {
      const { service } = setup();
      const publish = (password: string) => ({
        user: 'gateway',
        password,
        token: '',
        action: 'publish',
        path: CAMERA,
        query: '',
      });
      await expect(
        service.authorizeMedia(publish(SERVICE_TOKEN)),
      ).resolves.toBeUndefined();
      await expect(
        service.authorizeMedia(publish('wrong')),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('lets a viewer read with a valid token for the same camera', async () => {
      const { repository, service } = setup();
      repository.find.mockResolvedValue(gatewayRow());
      const { token } = await service.createViewToken(USER, FAMILY, CAMERA);
      await expect(
        service.authorizeMedia(read(token)),
      ).resolves.toBeUndefined();
      await expect(
        service.authorizeMedia({ ...read(''), query: `token=${token}` }),
      ).resolves.toBeUndefined();
      await expect(
        service.authorizeMedia(
          read(token, '55555555-5555-4555-8555-555555555555'),
        ),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('stops a viewer who has left the family', async () => {
      const { repository, service } = setup();
      repository.find.mockResolvedValue(gatewayRow());
      const { token } = await service.createViewToken(USER, FAMILY, CAMERA);
      repository.getFamilyAccess.mockResolvedValue(null);
      await expect(service.authorizeMedia(read(token))).rejects.toMatchObject({
        status: 401,
      });
    });

    it('denies other actions and garbage tokens', async () => {
      const { service } = setup();
      await expect(
        service.authorizeMedia({ ...read('v1.a.b'), action: 'api' }),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        service.authorizeMedia(read('v1.a.b')),
      ).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('gateway camera login', () => {
    const login = { username: 'admin', password: 'Cam-pass.123' };

    it('stores only a seal bound to the camera, never the password', async () => {
      const { repository, service } = setup();
      await expect(
        service.saveLogin(USER, FAMILY, CAMERA, login),
      ).resolves.toBeUndefined();
      const [, , cameraId, username, seal] = repository.saveLogin.mock
        .calls[0] as [string, string, string, string, (id: string) => string];
      expect(cameraId).toBe(CAMERA);
      expect(username).toBe('admin');
      const sealed = seal(CAMERA);
      expect(sealed.startsWith('v1.')).toBe(true);
      expect(sealed).not.toContain('Cam-pass');
    });

    it('maps the repository outcomes to errors', async () => {
      const { repository, service } = setup();
      repository.saveLogin.mockResolvedValueOnce({ outcome: 'forbidden' });
      await expect(
        service.saveLogin(USER, FAMILY, CAMERA, login),
      ).rejects.toMatchObject({ status: 403 });
      repository.saveLogin.mockResolvedValueOnce({ outcome: 'not_found' });
      await expect(
        service.saveLogin(USER, FAMILY, CAMERA, login),
      ).rejects.toMatchObject({ status: 404 });
      repository.saveLogin.mockResolvedValueOnce({
        outcome: 'invalid_configuration',
      });
      await expect(
        service.saveLogin(USER, FAMILY, CAMERA, login),
      ).rejects.toMatchObject({ code: ErrorCode.CAMERA_INACTIVE });
    });

    it('refuses to store a login without a credential key', async () => {
      const { repository, service, values } = setup();
      values['cameras.credentialKey'] = '';
      await expect(
        service.saveLogin(USER, FAMILY, CAMERA, login),
      ).rejects.toMatchObject({ status: 503 });
      expect(repository.saveLogin).not.toHaveBeenCalled();
    });

    it('shares the floor configuration with the worker only while both toggles are enabled', async () => {
      const { repository, service } = setup();
      const floorZones = [0, 500, 9000, 9500];
      const entry = {
        id: CAMERA,
        registerDeviceId: 'demo',
        floorConfigId: USER,
        floorZones,
        fallDetectionEnabled: true,
        familyAlertsEnabled: true,
      };
      repository.listRegistrations.mockResolvedValue([
        entry,
        { ...entry, fallDetectionEnabled: false },
        { ...entry, familyAlertsEnabled: false },
      ]);
      const [active, disabled, muted] = await service.listRegistrations();
      expect(active).toMatchObject({ floorZones, floorConfigId: USER });
      expect(disabled).not.toHaveProperty('floorConfigId');
      expect(muted).not.toHaveProperty('floorZones');
    });

    it('hands the gateway the opened login, null when absent or foreign', async () => {
      const { repository, service } = setup();
      const OTHER = '55555555-5555-4555-8555-555555555555';
      repository.listRegistrations.mockResolvedValue([
        {
          id: CAMERA,
          familyId: FAMILY,
          registerDeviceId: 'sn-0123456789abcdef',
          fallDetectionEnabled: true,
          gatewaySecret: sealCameraLogin(CREDENTIAL_KEY, CAMERA, login),
        },
        {
          id: OTHER,
          familyId: FAMILY,
          registerDeviceId: 'sn-fedcba9876543210',
          fallDetectionEnabled: false,
          // Copied from another camera: must not open here.
          gatewaySecret: sealCameraLogin(CREDENTIAL_KEY, CAMERA, login),
        },
        {
          id: '66666666-6666-4666-8666-666666666666',
          familyId: FAMILY,
          registerDeviceId: 'sn-00000000000000aa',
          fallDetectionEnabled: false,
          gatewaySecret: null,
        },
      ]);
      const rows = await service.listRegistrations();
      expect(rows.map((r) => r.login)).toEqual([login, null, null]);
      expect(rows[0]).toEqual({
        cameraId: CAMERA,
        deviceId: 'sn-0123456789abcdef',
        streamPath: CAMERA,
        fallDetectionEnabled: true,
        login,
      });
    });

    it('says whether a login is on file, never the login itself', async () => {
      const { repository, service } = setup();
      repository.find.mockResolvedValue(
        gatewayRow({ gatewayUsername: 'admin' }),
      );
      const camera = await service.detail(USER, FAMILY, CAMERA);
      expect(camera.hasLogin).toBe(true);
      expect(JSON.stringify(camera)).not.toContain('admin');
      repository.find.mockResolvedValue(gatewayRow());
      expect((await service.detail(USER, FAMILY, CAMERA)).hasLogin).toBe(false);
    });
  });

  it('lets the AI worker read any streamable camera with the service token', async () => {
    const { repository, service } = setup();
    const workerRead = (password: string) => ({
      user: 'gateway',
      password,
      token: '',
      action: 'read',
      path: CAMERA,
      query: '',
    });
    await expect(
      service.authorizeMedia(workerRead(SERVICE_TOKEN)),
    ).resolves.toBeUndefined();
    await expect(
      service.authorizeMedia(workerRead('wrong')),
    ).rejects.toMatchObject({ status: 401 });
    repository.findStreamable.mockResolvedValue(null);
    await expect(
      service.authorizeMedia(workerRead(SERVICE_TOKEN)),
    ).rejects.toMatchObject({ status: 401 });
  });
});
