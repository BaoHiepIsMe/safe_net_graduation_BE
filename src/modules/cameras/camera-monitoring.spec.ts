import type { PrismaService } from '../../infrastructure/database/prisma.service';
import { staleReason } from '../notifications/delivery-retry';
import { evaluateMonitoring, inventory } from './camera-monitoring';
import { CameraMonitoringRepository } from './camera-monitoring.repository';
import { cameraHeartbeatSchema } from './dto/camera.dto';

const start = new Date('2026-12-28T10:00:00Z');
const later = (s: number) => new Date(start.getTime() + 1000 * s);
const device = {
  id: 'cam',
  familyId: 'home',
  connectionStatus: 'online',
  lastOnlineAt: null,
  monitoringSince: null,
  monitoringStatus: null,
  monitoringEventId: null,
  fallDetectionEnabled: true,
  familyAlertsEnabled: true,
};
const beat = (service: string, activeCameraIds: string[], heardAt = start) => ({
  service,
  activeCameraIds,
  heardAt,
});

describe('per-camera protection', () => {
  it('accepts internal UUIDs, including the empty inventory, but no names or URLs', () => {
    const body = { service: 'gateway', streams: 1, diskFreePercent: 24 };
    for (const id of [[], ['11111111-1111-4111-8111-111111111111']]) {
      expect(
        cameraHeartbeatSchema.safeParse({ ...body, activeCameraIds: id })
          .success,
      ).toBe(true);
    }
    expect(
      cameraHeartbeatSchema.safeParse({
        ...body,
        activeCameraIds: ['rtsp://private'],
      }).success,
    ).toBe(false);
  });

  it('keeps video available when only the AI worker is missing and waits 2 min', () => {
    const problem = inventory([
      beat('gateway', ['cam']),
      beat('ai', ['other']),
    ]);
    expect(evaluateMonitoring(device, problem, start)).toMatchObject({
      status: 'ai_down',
      notify: false,
    });
    const waiting = {
      ...device,
      monitoringStatus: 'ai_down',
      monitoringSince: start,
    };
    expect(evaluateMonitoring(waiting, problem, later(119))).toBeNull();
    const ongoing = inventory([
      beat('gateway', ['cam'], later(120)),
      beat('ai', [], later(120)),
    ]);
    expect(evaluateMonitoring(waiting, ongoing, later(120))).toMatchObject({
      status: 'ai_down',
      notify: true,
    });
    const recovered = inventory([
      beat('gateway', ['cam']),
      beat('ai', ['cam']),
    ]);
    expect(evaluateMonitoring(waiting, recovered, later(90))).toMatchObject({
      status: 'protecting',
      notify: false,
    });
  });
  it('distinguishes a silent AI service from a missing camera and respects both settings', () => {
    const pulses = inventory([
      beat('gateway', ['cam'], later(120)),
      beat('ai', ['cam']),
    ]);
    expect(evaluateMonitoring(device, pulses, later(120))).toMatchObject({
      status: 'ai_down',
      notify: true,
    });
    expect(
      evaluateMonitoring(
        { ...device, fallDetectionEnabled: false },
        pulses,
        later(120),
      ),
    ).toMatchObject({ status: 'disabled', notify: false });
    expect(
      evaluateMonitoring(
        { ...device, familyAlertsEnabled: false },
        pulses,
        later(120),
      ),
    ).toMatchObject({ notify: false });
    expect(
      evaluateMonitoring(device, inventory([beat('gateway', [])]), start),
    ).toMatchObject({ status: 'camera_offline', notify: false });
  });
  it('detects a service that never reported, but prioritizes a persisted heartbeat after restart', () => {
    const silent = { gateway: start, ai: start };
    expect(
      evaluateMonitoring(device, inventory([], silent), later(120)),
    ).toMatchObject({ status: 'gateway_down', notify: true });
    const gateway = beat('gateway', ['cam'], later(120));
    expect(
      evaluateMonitoring(device, inventory([gateway], silent), later(120)),
    ).toMatchObject({ status: 'ai_down', notify: true });
    expect(
      evaluateMonitoring(
        device,
        inventory([gateway, beat('ai', ['cam'], later(119))], silent),
        later(120),
      ),
    ).toMatchObject({ status: 'protecting', notify: false });
  });

  it('never marks unverified or stale streams as protecting', () => {
    expect(evaluateMonitoring(device, inventory([]), start)?.status).toBe(
      'checking',
    );
    const pulses = inventory([beat('gateway', ['cam']), beat('ai', ['cam'])]);
    expect(
      evaluateMonitoring(
        { ...device, connectionStatus: 'offline' },
        pulses,
        start,
      )?.status,
    ).toBe('camera_offline');
    expect(
      evaluateMonitoring(
        { ...device, lastOnlineAt: later(20) },
        pulses,
        later(25),
      )?.status,
    ).toBe('checking');
  });

  it('groups a gateway outage across a family, persists before push, retries only live events and restores once', async () => {
    const cameras = ['one', 'two'].map((id) => ({
      ...device,
      id,
      name: id,
      monitoredMembers: [{ memberId: 'child', member: { userId: 'u' } }],
    }));
    let pulses = [beat('gateway', ['one', 'two']), beat('ai', ['one', 'two'])];
    const tx = {
      cameraServicePulse: { findMany: () => pulses },
      camera: {
        findMany: jest.fn(({ where }) =>
          cameras
            .filter(
              (c) =>
                !where.monitoringEventId ||
                where.monitoringEventId === c.monitoringEventId,
            )
            .map((row) => ({ ...row })),
        ),
        update: jest.fn(({ where, data }) =>
          Object.assign(
            cameras.find((c) => c.id === where.id)!,
            data,
          ),
        ),
      },
      familyMember: {
        findMany: jest.fn().mockResolvedValue([
          {
            userId: 'manager',
            isHired: false,
            family: { ownerUserId: 'manager' },
          },
          {
            userId: 'out-of-scope',
            isHired: true,
            careScopes: [{ targetMemberId: 'other' }],
            family: { ownerUserId: 'manager' },
          },
        ]),
      },
      profile: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'manager', Device: [{ id: 'phone' }] }]),
      },
      notification: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementation(({ data }) => ({ ...data, id: 'notice' })),
      },
      notificationDelivery: { createMany: jest.fn() },
    };
    const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
    const repo = new CameraMonitoringRepository(db as unknown as PrismaService);
    expect((await repo.sweep(start)).created).toHaveLength(0);
    const lost = await repo.sweep(later(120));
    expect(lost.changed).toHaveLength(2);
    expect(lost.created).toHaveLength(1);
    expect(tx.profile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['manager'] } } }),
    );
    expect(tx.notificationDelivery.createMany).toHaveBeenCalledTimes(1);
    expect(lost.created[0].notification.title).toContain('gián đoạn');
    expect((await repo.sweep(later(130))).created).toHaveLength(0);
    const retry = {
      ...lost.created[0].notification,
      related_id: cameras[0].monitoringEventId,
      related_table: 'camera_monitoring',
      recipient_user_id: 'manager',
      created_at: later(120),
      received_at: null,
      is_read: false,
    };
    const client = tx as unknown as Parameters<typeof staleReason>[0];
    expect(await staleReason(client, retry, later(130))).toBeNull();
    pulses = [
      beat('gateway', ['one', 'two'], later(145)),
      beat('ai', ['one', 'two'], later(145)),
    ];
    const restored = await repo.sweep(later(150));
    expect(restored.created).toHaveLength(1);
    expect(restored.created[0].notification.title).toContain('khôi phục');
    expect(await staleReason(client, retry, later(150))).toBe('source_closed');
    expect((await repo.sweep(later(160))).created).toHaveLength(0);
  });
});
