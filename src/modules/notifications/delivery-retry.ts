import { Prisma } from '../../generated/prisma/client';
import { authorizedSosRecipients } from '../sos/sos.repository';
import {
  lyingRecipients,
  monitoringRecipients,
} from './camera-monitoring-notifications';
import { openFallRecipients } from './fall-recipients';
import {
  NOTIFICATION_DELIVERY_BACKOFF_MS,
  NOTIFICATION_DELIVERY_MAX_AGE_MS,
  NOTIFICATION_DELIVERY_MAX_ATTEMPTS,
  NOTIFICATION_RETRY_LEASE_MS,
  NOTIFICATION_SOURCE_FALL_EVENT,
  NOTIFICATION_SOURCE_CAMERA_MONITORING,
  NOTIFICATION_SOURCE_CAMERA_LYING,
  NOTIFICATION_SOURCE_MESSAGE,
  NOTIFICATION_SOURCE_SOS_EVENT,
} from './notifications.constants';

type Db = Prisma.TransactionClient;

/**
 * When a delivery that failed [attempts] times is tried again: `now` for an
 * immediate retry, null when it must give up.
 */
export function nextAttemptAt(attempts: number, now: Date): Date | null {
  if (attempts >= NOTIFICATION_DELIVERY_MAX_ATTEMPTS) return null;
  const delay = NOTIFICATION_DELIVERY_BACKOFF_MS[attempts - 1];
  if (delay === undefined) return null;
  return new Date(now.getTime() + delay);
}

/**
 * Announcements to everyone are retried apart, so that however many there are
 * they never stand in front of an alert.
 */
export type DeliveryLane = 'alerts' | 'announcements';

/**
 * Claims up to [limit] due deliveries for this sweep. `SKIP LOCKED` keeps
 * two sweeps (two instances) from taking the same row, and the lease hides
 * the claimed rows until their attempt is recorded.
 */
export async function claimDueDeliveries(
  db: Db,
  now: Date,
  limit: number,
  leaseToken: string,
  lane: DeliveryLane = 'alerts',
): Promise<string[]> {
  const leaseUntil = new Date(now.getTime() + NOTIFICATION_RETRY_LEASE_MS);
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE "public"."notification_deliveries" AS d
    SET "lease_until" = ${leaseUntil}, "lease_token" = ${leaseToken}::uuid, "updated_at" = ${now}
    WHERE d."id" IN (
      SELECT "id" FROM "public"."notification_deliveries" AS due
      WHERE "status" = 'pending' AND "next_attempt_at" <= ${now}
        AND ("lease_until" IS NULL OR "lease_until" <= ${now})
        AND EXISTS (SELECT 1 FROM "public"."notifications" AS n
          WHERE n."id" = due."notification_id"
            AND (n."notification_type" = 'announcement') = ${lane === 'announcements'})
      ORDER BY "next_attempt_at"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING d."id"`;
  return rows.map((row) => row.id);
}

export interface RetryNotification {
  recipient_user_id: string;
  notification_type: string;
  related_table: string | null;
  related_id: string | null;
  is_read: boolean;
  received_at: Date | null;
  created_at: Date;
  metadata: unknown;
}

/**
 * Why a push should no longer go out, or null when it still should: the
 * user already saw it, it is too old, or what it announces is over (an SOS
 * or fall closed, a call no longer ringing, a message unsent).
 */
export async function staleReason(
  db: Db,
  notification: RetryNotification,
  now: Date,
): Promise<string | null> {
  if (notification.is_read || notification.received_at) return 'seen';
  if (
    now.getTime() - notification.created_at.getTime() >
    NOTIFICATION_DELIVERY_MAX_AGE_MS
  ) {
    return 'expired';
  }
  const id = notification.related_id;
  if (!id) return null;
  switch (notification.related_table) {
    case NOTIFICATION_SOURCE_SOS_EVENT: {
      const sos = await db.sosEvent.findUnique({
        where: { id },
        select: { status: true, actorUserId: true },
      });
      if (sos?.status !== 'active') return 'source_closed';
      const allowed = await db.sosRecipient.findFirst({
        where: {
          ...authorizedSosRecipients(id, sos.actorUserId),
          recipientUserId: {
            equals: notification.recipient_user_id,
            not: sos.actorUserId,
          },
        },
        select: { id: true },
      });
      return allowed ? null : 'access_revoked';
    }
    case NOTIFICATION_SOURCE_FALL_EVENT: {
      const current = await openFallRecipients(db, id);
      if (!current) return 'source_closed';
      return current.recipientUserIds.has(notification.recipient_user_id)
        ? null
        : 'access_revoked';
    }
    case NOTIFICATION_SOURCE_CAMERA_LYING: {
      const meta = notification.metadata as Record<string, unknown> | null;
      if (
        typeof meta?.cameraId !== 'string' ||
        typeof meta.floorConfigId !== 'string' ||
        typeof meta.occurredAt !== 'string'
      )
        return 'source_closed';
      if (now.getTime() - Date.parse(meta.occurredAt) > 300_000)
        return 'expired';
      const current = await lyingRecipients(
        db,
        meta.cameraId,
        meta.floorConfigId,
      );
      if (!current.cameras.length) return 'source_closed';
      return current.recipients.has(notification.recipient_user_id)
        ? null
        : 'access_revoked';
    }
    case NOTIFICATION_SOURCE_CAMERA_MONITORING: {
      const current = await monitoringRecipients(db, id);
      if (!current.cameras.length) return 'source_closed';
      return current.recipients.has(notification.recipient_user_id)
        ? null
        : 'access_revoked';
    }
    case NOTIFICATION_SOURCE_MESSAGE: {
      const message = await db.message.findUnique({
        where: { id },
        select: { deletedAt: true },
      });
      return message && !message.deletedAt ? null : 'source_closed';
    }
  }
  if (notification.notification_type === 'call_incoming') {
    const call = await db.callLog.findUnique({
      where: { id },
      select: { status: true, expiresAt: true },
    });
    const ringing = call?.status === 'ringing' && call.expiresAt > now;
    return ringing ? null : 'source_closed';
  }
  return null;
}
