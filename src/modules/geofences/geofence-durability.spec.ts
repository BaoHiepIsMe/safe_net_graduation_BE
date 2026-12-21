import { GeofenceEvaluationService } from './geofence-evaluation.service';
import { GeofencesRepository } from './geofences.repository';
import { LocationsRepository } from '../locations/locations.repository';
import { Prisma } from '../../generated/prisma/client';

describe('durable geofence handoff', () => {
  it('leaves a committed event retryable until notification creation succeeds', async () => {
    const repository: any = {
      claimNotificationJobs: jest.fn().mockResolvedValue([{ id: 'event' }]),
      completeNotificationJob: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const notifications: any = {
      processGeofenceEvent: jest
        .fn()
        .mockRejectedValueOnce(new Error('temporary'))
        .mockResolvedValue([]),
    };
    const service = new GeofenceEvaluationService(
      repository,
      { emitToUser: jest.fn() } as any,
      notifications,
    );
    await service.repairNotifications();
    expect(repository.completeNotificationJob).not.toHaveBeenCalled();
    await service.repairNotifications();
    expect(notifications.processGeofenceEvent).toHaveBeenCalledTimes(2);
    expect(repository.completeNotificationJob).toHaveBeenCalledWith('event');
  });

  it('runs geofence evaluation before the location transaction commits and propagates failure', async () => {
    const point = {
      id: 'point',
      latitude: new Prisma.Decimal(1),
      longitude: new Prisma.Decimal(2),
      recordedAt: new Date(),
      createdAt: new Date(),
    };
    const tx: any = {
      device: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ isActive: true, isPrimaryTracking: true }),
        update: jest.fn(),
      },
      currentLocation: { findUnique: jest.fn().mockResolvedValue(null) },
      location: { create: jest.fn().mockResolvedValue(point) },
      $queryRaw: jest.fn().mockResolvedValue([{}]),
      familyMember: { findMany: jest.fn().mockResolvedValue([]) },
      userSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      locationShareViewer: { findMany: jest.fn().mockResolvedValue([]) },
    };
    let committed = false;
    const prisma: any = {
      $transaction: jest.fn(async (work: any) => {
        const r = await work(tx);
        committed = true;
        return r;
      }),
    };
    const geofences: any = {
      evaluateCommittedLocation: jest.fn((_point: any, client: any) => {
        expect(client).toBe(tx);
        expect(committed).toBe(false);
        throw new Error('geofence write failed');
      }),
    };
    const repo = new LocationsRepository(prisma, geofences);
    await expect(
      repo.ingest('user', 'device', {
        latitude: 1,
        longitude: 2,
        recordedAt: point.recordedAt,
      }),
    ).rejects.toThrow('geofence write failed');
    expect(committed).toBe(false);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
  });

  it('claims bounded jobs with SKIP LOCKED and preserves historical events without a marker', async () => {
    const db: any = { $queryRaw: jest.fn().mockResolvedValue([]) };
    await new GeofencesRepository(db).claimNotificationJobs();
    const sql = db.$queryRaw.mock.calls[0][0].strings.join(' ');
    expect(sql).toContain('notification_due_at <= now()');
    expect(sql).toContain('LIMIT 50 FOR UPDATE SKIP LOCKED');
  });
});
