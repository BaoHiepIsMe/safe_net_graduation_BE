import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { serializableWrite } from '../../infrastructure/database/serializable-write';

export interface SignedInDevice {
  id: string;
  deviceName: string | null;
  platform: string;
  operatingSystem: string | null;
  sessionId: string;
  lastSeenAt: Date;
  signedInAt: Date | null;
  latitude: number | null;
  longitude: number | null;
}

/**
 * Supabase Auth sessions of a user and the devices signed in with them.
 *
 * Raw SQL because `auth.sessions` is Supabase's table: Prisma does not model
 * it, and the Auth API cannot end one chosen session. Deleting the row is what
 * Auth itself does on logout: its refresh tokens go with it, and an access
 * token of a missing session is refused.
 */
@Injectable()
export class SessionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Devices whose session is still alive, most recently seen first. */
  listDevices(userId: string) {
    return this.prisma.$queryRaw<SignedInDevice[]>`
      SELECT d.id, d.device_name AS "deviceName", d.device_type AS "platform",
             d.os AS "operatingSystem", d.auth_session_id AS "sessionId",
             d.last_seen_at AS "lastSeenAt", s.created_at AS "signedInAt",
             l.latitude::float8 AS "latitude",
             l.longitude::float8 AS "longitude"
      FROM public.devices d
      JOIN auth.sessions s ON s.id = d.auth_session_id AND s.user_id = d.user_id
      LEFT JOIN LATERAL (
        SELECT latitude, longitude FROM public.locations
        WHERE device_id = d.id ORDER BY recorded_at DESC LIMIT 1
      ) l ON true
      WHERE d.user_id = ${userId}::uuid AND d.is_active
        AND (s.not_after IS NULL OR s.not_after > now())
      ORDER BY d.last_seen_at DESC`;
  }

  /** The active devices signed in with another session, or none known. */
  listOtherDevices(userId: string, sessionId: string) {
    return this.prisma.$queryRaw<
      { sessionId: string | null; fcmToken: string | null }[]
    >`
      SELECT auth_session_id AS "sessionId", fcm_token AS "fcmToken"
      FROM public.devices
      WHERE user_id = ${userId}::uuid AND is_active
        AND auth_session_id IS DISTINCT FROM ${sessionId}::uuid`;
  }

  /** Live sessions no active device has reported, such as an old install. */
  async countUnidentified(userId: string, currentSessionId: string) {
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM auth.sessions s
      WHERE s.user_id = ${userId}::uuid AND s.id <> ${currentSessionId}::uuid
        AND (s.not_after IS NULL OR s.not_after > now())
        AND NOT EXISTS (
          SELECT 1 FROM public.devices d
          WHERE d.auth_session_id = s.id AND d.user_id = s.user_id AND d.is_active
        )`;
    return row?.count ?? 0;
  }

  /** Signs out one device; null when it is not a signed-in device of [userId]. */
  revokeDevice(userId: string, deviceId: string, currentSessionId: string) {
    return serializableWrite(this.prisma, async (tx) => {
      const device = await tx.device.findFirst({
        where: {
          id: deviceId,
          userId,
          isActive: true,
          authSessionId: { not: null },
        },
        select: { authSessionId: true },
      });
      if (!device?.authSessionId) return null;
      const sessionId = device.authSessionId;
      if (sessionId === currentSessionId) return 'current' as const;
      await tx.$executeRaw`
        DELETE FROM auth.sessions
        WHERE id = ${sessionId}::uuid AND user_id = ${userId}::uuid`;
      await tx.device.updateMany({
        where: { userId, authSessionId: sessionId },
        data: this.signedOut(),
      });
      await this.keepTracking(tx, userId, currentSessionId);
      return [sessionId];
    });
  }

  /** Signs out every device, except [keepSessionId]'s; returns the sessions. */
  revokeAll(userId: string, keepSessionId: string | null = null) {
    return serializableWrite(this.prisma, async (tx) => {
      const sessions = await tx.$queryRaw<{ id: string }[]>`
        DELETE FROM auth.sessions
        WHERE user_id = ${userId}::uuid
          AND id IS DISTINCT FROM ${keepSessionId}::uuid
        RETURNING id`;
      // Null (not linked yet) counts as another device: `not` skips nulls.
      const others = {
        userId,
        isActive: true,
        ...(keepSessionId
          ? {
              OR: [
                { authSessionId: null },
                { authSessionId: { not: keepSessionId } },
              ],
            }
          : {}),
      };
      const devices = await tx.device.findMany({
        where: others,
        select: { authSessionId: true },
      });
      await tx.device.updateMany({ where: others, data: this.signedOut() });
      if (keepSessionId) await this.keepTracking(tx, userId, keepSessionId);
      return [
        ...new Set([
          ...sessions.map((row) => row.id),
          ...devices.flatMap((row) => row.authSessionId ?? []),
        ]),
      ];
    });
  }

  private signedOut() {
    return {
      isActive: false,
      isPrimaryTracking: false,
      fcmToken: null,
      updatedAt: new Date(),
    };
  }

  /** The family keeps a location source when the tracking phone was removed. */
  private async keepTracking(
    tx: Parameters<Parameters<typeof serializableWrite>[1]>[0],
    userId: string,
    sessionId: string,
  ) {
    const primary = await tx.device.count({
      where: { userId, isActive: true, isPrimaryTracking: true },
    });
    if (primary) return;
    await tx.device.updateMany({
      where: { userId, isActive: true, authSessionId: sessionId },
      data: { isPrimaryTracking: true, updatedAt: new Date() },
    });
  }
}
