import { randomUUID } from 'node:crypto';
import { serializableWrite } from '../../infrastructure/database/serializable-write';
import {
  requestFingerprint,
  verifyFingerprint,
} from '../../common/utils/request-fingerprint';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  CameraConnectionDto,
  CameraCursor,
  CameraListQueryDto,
  CreateCameraDto,
  UpdateCameraDto,
} from './dto/camera.dto';

export const internalCameraSelect = {
  id: true,
  familyId: true,
  name: true,
  locationLabel: true,
  connectionUrl: true,
  status: true,
  vendor: true,
  fallDetectionEnabled: true,
  familyAlertsEnabled: true,
  floorZones: true,
  registerDeviceId: true,
  connectionStatus: true,
  monitoringStatus: true,
  pairingExpiresAt: true,
  /** Only whether a login is on file; the sealed secret is never selected here. */
  gatewayUsername: true,
  lastOnlineAt: true,
  model: true,
  monitoredMembers: {
    select: { memberId: true },
    orderBy: { createdAt: 'asc' },
  },
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.CameraSelect;

export type InternalCameraRow = Prisma.CameraGetPayload<{
  select: typeof internalCameraSelect;
}>;

/** A new device id and how long it waits for the first registration. */
export interface CameraPairing {
  deviceId: string;
  expiresAt: Date;
}

/** Gateway cameras the gateway should accept right now. */
function acceptedRegistrationWhere(now: Date): Prisma.CameraWhereInput {
  return {
    vendor: 'dahua',
    status: 'active',
    registerDeviceId: { not: null },
    family: { status: 'active' },
    OR: [
      { connectionStatus: { in: ['online', 'offline'] } },
      { connectionStatus: 'pending', pairingExpiresAt: { gt: now } },
    ],
  };
}

@Injectable()
export class CamerasRepository {
  constructor(private readonly prisma: PrismaService) {}

  getFamilyAccess(userId: string, familyId: string) {
    return this.prisma.familyMember.findFirst({
      where: {
        userId,
        familyId,
        status: 'accepted',
        family: { status: 'active' },
      },
      select: {
        id: true,
        userId: true,
        canManageCare: true,
        isHired: true,
        profile: { select: { dateOfBirth: true } },
        family: { select: { ownerUserId: true } },
      },
    });
  }

  /** Users who may see the family's cameras, read fresh for each event. */
  async memberUserIds(familyId: string) {
    const rows = await this.prisma.familyMember.findMany({
      where: { familyId, status: 'accepted', family: { status: 'active' } },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  async create(
    userId: string,
    familyId: string,
    dto: CreateCameraDto,
    pairing?: CameraPairing,
  ) {
    const fingerprint = requestFingerprint({
      familyId,
      ...dto,
      memberIds: dto.memberIds ? [...dto.memberIds].sort() : undefined,
    });
    return serializableWrite(
      this.prisma,
      async (tx) => {
        if (!(await this.findCameraAdmin(tx, userId, familyId))) {
          return { outcome: 'forbidden' as const };
        }
        if (dto.clientRequestId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`camera-create:${userId}:${dto.clientRequestId}`}, 0))`,
          );
          const existing = await tx.camera.findUnique({
            where: {
              creatorUserId_clientRequestId: {
                creatorUserId: userId,
                clientRequestId: dto.clientRequestId,
              },
            },
            select: { ...internalCameraSelect, requestFingerprint: true },
          });
          if (existing) {
            verifyFingerprint(existing.requestFingerprint, fingerprint);
            return { outcome: 'created' as const, camera: existing };
          }
        }
        if (
          dto.memberIds &&
          !(await this.allAcceptedMembers(tx, familyId, dto.memberIds))
        ) {
          return { outcome: 'invalid_members' as const };
        }
        const gateway = dto.vendor === 'dahua' && pairing;
        const camera = await tx.camera.create({
          data: {
            familyId,
            creatorUserId: userId,
            clientRequestId: dto.clientRequestId,
            requestFingerprint: dto.clientRequestId ? fingerprint : null,
            name: dto.name,
            locationLabel: dto.locationLabel,
            connectionUrl: gateway ? null : dto.connectionUrl,
            // A new gateway camera watching members starts with fall
            // detection on; the same rule as update() keeps it off otherwise.
            fallDetectionEnabled: Boolean(gateway && dto.memberIds?.length),
            status: 'active',
            vendor: gateway ? 'dahua' : 'generic',
            ...(gateway
              ? {
                  registerDeviceId: pairing.deviceId,
                  connectionStatus: 'pending',
                  pairingExpiresAt: pairing.expiresAt,
                }
              : {}),
            ...(dto.memberIds
              ? {
                  monitoredMembers: {
                    createMany: {
                      data: dto.memberIds.map((memberId) => ({ memberId })),
                    },
                  },
                }
              : {}),
          },
          select: internalCameraSelect,
        });
        return { outcome: 'created' as const, camera };
      },
      true,
    );
  }

  list(familyId: string, query: CameraListQueryDto, cursor?: CameraCursor) {
    return this.prisma.camera.findMany({
      where: {
        familyId,
        ...(query.active === 'all'
          ? {}
          : { status: query.active === 'true' ? 'active' : 'inactive' }),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: internalCameraSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  find(familyId: string, cameraId: string) {
    return this.prisma.camera.findFirst({
      where: { id: cameraId, familyId },
      select: internalCameraSelect,
    });
  }

  async update(
    userId: string,
    familyId: string,
    cameraId: string,
    dto: UpdateCameraDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCamera(tx, cameraId);
      if (!(await this.findCameraAdmin(tx, userId, familyId))) {
        return { outcome: 'forbidden' as const };
      }
      const existing = await tx.camera.findFirst({
        where: { id: cameraId, familyId },
        select: {
          id: true,
          status: true,
          vendor: true,
          fallDetectionEnabled: true,
          floorZones: true,
          familyAlertsEnabled: true,
          monitoredMembers: { select: { memberId: true } },
        },
      });
      if (!existing) return { outcome: 'not_found' as const };
      if (
        dto.isActive === false &&
        existing.status === 'inactive' &&
        Object.keys(dto).length === 1
      ) {
        const camera = await tx.camera.findUniqueOrThrow({
          where: { id: cameraId },
          select: internalCameraSelect,
        });
        return { outcome: 'unchanged' as const, camera };
      }
      if (
        dto.memberIds &&
        !(await this.allAcceptedMembers(tx, familyId, dto.memberIds))
      ) {
        return { outcome: 'invalid_members' as const };
      }
      const gateway = existing.vendor === 'dahua';
      if (
        (!gateway && dto.floorZones !== undefined) ||
        (gateway && dto.connectionUrl)
      ) {
        return { outcome: 'invalid_configuration' as const };
      }
      // Fall detection runs only on gateway cameras, for named members.
      const memberCount = dto.memberIds
        ? dto.memberIds.length
        : existing.monitoredMembers.length;
      const detecting =
        dto.fallDetectionEnabled ?? existing.fallDetectionEnabled;
      if (detecting && (!gateway || memberCount === 0)) {
        return { outcome: 'invalid_configuration' as const };
      }
      const changedMembers =
        dto.memberIds &&
        (dto.memberIds.length !== existing.monitoredMembers.length ||
          existing.monitoredMembers.some(
            (m) => !dto.memberIds?.includes(m.memberId),
          ));
      const zones =
        dto.isActive === false ? [] : (dto.floorZones ?? existing.floorZones);
      const renewZones =
        gateway &&
        (dto.floorZones !== undefined ||
          dto.isActive === false ||
          detecting !== existing.fallDetectionEnabled ||
          changedMembers ||
          (dto.familyAlertsEnabled !== undefined &&
            dto.familyAlertsEnabled !== existing.familyAlertsEnabled));
      if (dto.memberIds) {
        await tx.cameraMonitoredMember.deleteMany({ where: { cameraId } });
        await tx.cameraMonitoredMember.createMany({
          data: dto.memberIds.map((memberId) => ({ cameraId, memberId })),
        });
      }
      const camera = await tx.camera.update({
        where: { id: cameraId },
        data: {
          ...(renewZones
            ? {
                floorZones: zones,
                floorConfigId: zones.length ? randomUUID() : null,
              }
            : {}),
          ...((dto.fallDetectionEnabled !== undefined &&
            detecting !== existing.fallDetectionEnabled) ||
          dto.isActive === false ||
          dto.familyAlertsEnabled === false
            ? {
                monitoringStatus: null,
                monitoringSince: null,
                monitoringEventId: null,
              }
            : {}),
          name: dto.name,
          locationLabel: dto.locationLabel,
          connectionUrl: gateway ? undefined : dto.connectionUrl,
          ...(dto.familyAlertsEnabled === undefined
            ? {}
            : { familyAlertsEnabled: dto.familyAlertsEnabled }),
          ...(dto.fallDetectionEnabled === undefined
            ? {}
            : { fallDetectionEnabled: dto.fallDetectionEnabled }),
          ...(dto.isActive === undefined
            ? {}
            : { status: dto.isActive ? 'active' : 'inactive' }),
          // A removed camera keeps no login for the gateway.
          ...(dto.isActive === false
            ? { gatewayUsername: null, gatewaySecret: null }
            : {}),
          updatedAt: new Date(),
        },
        select: internalCameraSelect,
      });
      return { outcome: 'updated' as const, camera };
    });
  }

  deactivate(userId: string, familyId: string, cameraId: string) {
    return this.update(userId, familyId, cameraId, { isActive: false });
  }

  /**
   * Gives an active gateway camera a new device id to register with, e.g.
   * after the first pairing expired or the camera was reset.
   */
  async restartPairing(
    userId: string,
    familyId: string,
    cameraId: string,
    pairing: CameraPairing,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCamera(tx, cameraId);
      if (!(await this.findCameraAdmin(tx, userId, familyId))) {
        return { outcome: 'forbidden' as const };
      }
      const existing = await tx.camera.findFirst({
        where: { id: cameraId, familyId },
        select: { status: true, vendor: true },
      });
      if (!existing) return { outcome: 'not_found' as const };
      if (existing.vendor !== 'dahua' || existing.status !== 'active') {
        return { outcome: 'invalid_configuration' as const };
      }
      const camera = await tx.camera.update({
        where: { id: cameraId },
        data: {
          registerDeviceId: pairing.deviceId,
          floorZones: [],
          floorConfigId: null,
          connectionStatus: 'pending',
          monitoringStatus: null,
          monitoringSince: null,
          monitoringEventId: null,
          pairingExpiresAt: pairing.expiresAt,
          updatedAt: new Date(),
        },
        select: internalCameraSelect,
      });
      return { outcome: 'updated' as const, camera };
    });
  }

  /** Gateway cameras the gateway should accept registrations from. */
  listRegistrations(now: Date) {
    return this.prisma.camera.findMany({
      where: acceptedRegistrationWhere(now),
      select: {
        id: true,
        familyId: true,
        registerDeviceId: true,
        fallDetectionEnabled: true,
        familyAlertsEnabled: true,
        floorZones: true,
        floorConfigId: true,
        gatewaySecret: true,
      },
      orderBy: { id: 'asc' },
    });
  }

  /**
   * Stores the sealed login of an active gateway camera, replacing any
   * earlier one. [seal] gets the camera id the seal is bound to.
   */
  async saveLogin(
    userId: string,
    familyId: string,
    cameraId: string,
    username: string,
    seal: (cameraId: string) => string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCamera(tx, cameraId);
      if (!(await this.findCameraAdmin(tx, userId, familyId))) {
        return { outcome: 'forbidden' as const };
      }
      const existing = await tx.camera.findFirst({
        where: { id: cameraId, familyId },
        select: { id: true, status: true, vendor: true },
      });
      if (!existing) return { outcome: 'not_found' as const };
      if (existing.vendor !== 'dahua' || existing.status !== 'active') {
        return { outcome: 'invalid_configuration' as const };
      }
      await tx.camera.update({
        where: { id: existing.id },
        data: {
          gatewayUsername: username,
          gatewaySecret: seal(existing.id),
          updatedAt: new Date(),
        },
        select: { id: true },
      });
      return { outcome: 'saved' as const };
    });
  }

  /**
   * The gateway says a registered camera came online or went offline.
   * Null when the device id is unknown, the camera is off, or its pairing
   * expired before the camera first registered.
   */
  async reportConnection(
    deviceId: string,
    dto: CameraConnectionDto,
    now: Date,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.camera.findFirst({
        // The device id goes last: the shared filter only requires one.
        where: {
          ...acceptedRegistrationWhere(now),
          registerDeviceId: deviceId,
        },
        select: { id: true, connectionStatus: true },
      });
      if (!existing) return null;
      await this.lockCamera(tx, existing.id);
      const current = await tx.camera.findFirst({
        where: {
          ...acceptedRegistrationWhere(now),
          id: existing.id,
          registerDeviceId: deviceId,
        },
        select: { connectionStatus: true },
      });
      if (!current) return null;
      const camera = await tx.camera.update({
        where: { id: existing.id },
        data: {
          connectionStatus: dto.status,
          ...(dto.status === 'online'
            ? { lastOnlineAt: now, pairingExpiresAt: null }
            : {}),
          ...(dto.serialNumber ? { serialNumber: dto.serialNumber } : {}),
          ...(dto.model ? { model: dto.model } : {}),
          updatedAt: now,
        },
        select: {
          id: true,
          familyId: true,
          fallDetectionEnabled: true,
        },
      });
      return {
        camera,
        changed: current.connectionStatus !== dto.status,
      };
    });
  }

  /** An active gateway camera in an active family, for the media server. */
  findStreamable(cameraId: string) {
    return this.prisma.camera.findFirst({
      where: {
        id: cameraId,
        vendor: 'dahua',
        status: 'active',
        family: { status: 'active' },
      },
      select: { id: true, familyId: true },
    });
  }

  private lockCamera(tx: Prisma.TransactionClient, cameraId: string) {
    return tx.$queryRaw(
      Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`camera:${cameraId}`}, 0))`,
    );
  }

  /** The caller may manage the family's cameras (care manager or owner). */
  private findCameraAdmin(
    tx: Prisma.TransactionClient,
    userId: string,
    familyId: string,
  ) {
    return tx.familyMember.findFirst({
      where: {
        userId,
        familyId,
        status: 'accepted',
        family: { status: 'active' },
        OR: [
          { canManageCare: true, isHired: false },
          { family: { ownerUserId: userId } },
        ],
      },
      select: { id: true },
    });
  }

  private async allAcceptedMembers(
    tx: Prisma.TransactionClient,
    familyId: string,
    memberIds: string[],
  ) {
    const count = await tx.familyMember.count({
      where: { id: { in: memberIds }, familyId, status: 'accepted' },
    });
    return count === memberIds.length;
  }
}
