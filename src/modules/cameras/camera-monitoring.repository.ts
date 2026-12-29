import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { serializableWrite } from '../../infrastructure/database/serializable-write';
import type { LyingAlertDto } from './dto/camera.dto';
import {
  createLyingNotifications,
  createMonitoringNotifications,
} from '../notifications/camera-monitoring-notifications';
import type { CreatedNotifications } from '../notifications/source-notifications';
import {
  evaluateMonitoring,
  inventory,
  type SilentSince,
} from './camera-monitoring';

@Injectable()
export class CameraMonitoringRepository {
  constructor(private readonly prisma: PrismaService) {}

  async record(service: 'ai' | 'gateway', activeCameraIds: string[]) {
    const data = { activeCameraIds, heardAt: new Date() };
    await this.prisma.cameraServicePulse.upsert({
      where: { service },
      create: { service, ...data },
      update: data,
    });
  }

  lyingAlert(dto: LyingAlertDto) {
    return serializableWrite(this.prisma, (tx) =>
      createLyingNotifications(tx, dto, new Date()),
    );
  }

  sweep(now: Date, silent: SilentSince = {}) {
    return serializableWrite(this.prisma, async (tx) => {
      const pulses = inventory(await tx.cameraServicePulse.findMany(), silent);
      const cameras = await tx.camera.findMany({
        where: {
          status: 'active',
          family: { status: 'active' },
          vendor: 'dahua',
          connectionStatus: { in: ['online', 'offline'] },
          registerDeviceId: { not: null },
        },
        select: {
          id: true,
          familyId: true,
          connectionStatus: true,
          fallDetectionEnabled: true,
          familyAlertsEnabled: true,
          monitoringStatus: true,
          monitoringSince: true,
          monitoringEventId: true,
          lastOnlineAt: true,
        },
        orderBy: { id: 'asc' },
      });
      const changed = [];
      // Share one source per family and cause, including gateway-wide outages.
      const groups = new Map<string, string>();
      for (const camera of cameras) {
        const next = evaluateMonitoring(camera, pulses, now);
        if (!next) continue;
        let eventId = next.keepIncident ? camera.monitoringEventId : null;
        if (next.notify) {
          const key = camera.familyId + ':' + next.status;
          eventId = groups.get(key) ?? randomUUID();
          groups.set(key, eventId);
        }
        await tx.camera.update({
          where: { id: camera.id },
          data: {
            monitoringStatus: next.status,
            monitoringSince: next.since,
            monitoringEventId: eventId,
          },
          select: { id: true },
        });
        if (camera.monitoringStatus !== next.status)
          changed.push({ familyId: camera.familyId, id: camera.id });
      }
      const created: CreatedNotifications = [];
      for (const id of groups.values())
        created.push(...(await createMonitoringNotifications(tx, id, now)));
      return { changed, created };
    });
  }
}
