import { updateCameraSchema, lyingAlertSchema } from './dto/camera.dto';
import { createLyingNotifications } from '../notifications/camera-monitoring-notifications';
import { staleReason } from '../notifications/delivery-retry';
import type { Prisma } from '../../generated/prisma/client';
import { randomUUID } from 'node:crypto';

describe('floor areas and prolonged lying', () => {
  const now = new Date();
  const dto = {
    cameraId: randomUUID(),
    floorConfigId: randomUUID(),
    clientRequestId: randomUUID(),
    detectedAt: now.toISOString(),
  };
  it('accepts only normalized rectangles or an explicit clear', () => {
    for (const floorZones of [
      [],
      [0, 0, 10000, 10000],
      [1, 2, 500, 600, 1000, 1000, 2000, 2000],
    ])
      expect(updateCameraSchema.safeParse({ floorZones }).success).toBe(true);
    for (const floorZones of [
      null,
      [0, 0, 1],
      [0, 0, 0, 1000],
      [1.5, 2, 300, 400],
      [1000, 0, 500, 500],
      [-1, 0, 1000, 1000],
      [0, 0, 300, 10001],
      Array(6).fill([0, 0, 1000, 1000]).flat(),
    ])
      expect(updateCameraSchema.safeParse({ floorZones }).success).toBe(false);
    expect(lyingAlertSchema.safeParse(dto).success).toBe(true);
    expect(
      lyingAlertSchema.safeParse({ ...dto, confidence: 0.99 }).success,
    ).toBe(false);
  });
  it('notifies current care recipients once, without a fall record, and rechecks the exact config at delivery', async () => {
    const tx = {
      camera: {
        findMany: jest.fn().mockResolvedValue([
          {
            familyId: 'home',
            name: 'Hall',
            monitoredMembers: [
              { memberId: 'target', member: { userId: 'senior' } },
            ],
          },
        ]),
      },
      familyMember: {
        findMany: jest.fn().mockResolvedValue([
          {
            userId: 'manager',
            isHired: false,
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
    const db = tx as unknown as Prisma.TransactionClient;
    const created = await createLyingNotifications(db, dto, now);
    expect(created).toHaveLength(1);
    expect(tx.camera.findMany.mock.calls[0][0].where).toMatchObject({
      id: dto.cameraId,
      floorConfigId: dto.floorConfigId,
      familyAlertsEnabled: true,
      fallDetectionEnabled: true,
      status: 'active',
      floorZones: { isEmpty: false },
    });
    expect(created[0].notification).toMatchObject({
      notification_type: 'camera_lying',
      related_id: dto.clientRequestId,
      title: 'Phát hiện người nằm bất thường',
    });
    tx.notification.findUnique.mockResolvedValue({ id: 'notice' });
    expect(await createLyingNotifications(db, dto, now)).toHaveLength(0);
    expect(tx.notificationDelivery.createMany).toHaveBeenCalledTimes(1);
    const retry = {
      ...created[0].notification,
      related_id: dto.clientRequestId,
      related_table: 'camera_lying',
      recipient_user_id: 'manager',
      received_at: null,
      is_read: false,
      created_at: now,
    };
    expect(await staleReason(db, retry, now)).toBeNull();
    tx.camera.findMany.mockResolvedValue([]);
    expect(await staleReason(db, retry, now)).toBe('source_closed');
    expect(await createLyingNotifications(db, dto, now)).toHaveLength(0);
  });
  it('discards observations over five minutes old before looking up the camera', async () => {
    expect(
      await createLyingNotifications(
        {} as Prisma.TransactionClient,
        dto,
        new Date(now.getTime() + 301000),
      ),
    ).toEqual([]);
  });
});
