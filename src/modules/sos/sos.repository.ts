import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  CreateSosContactDto,
  SosContactListQueryDto,
  SosHistoryCursor,
  SosHistoryQueryDto,
  TriggerSosDto,
  UpdateSosContactDto,
  UpdateSosLocationDto,
} from './dto/sos.dto';
import { findGuardianUserIds } from '../families/care-scope.util';
import { NOTIFICATION_SOURCE_SOS_EVENT } from '../notifications/notifications.constants';
import { SOS_TRANSACTION_RETRY_LIMIT, SosStatus } from './sos.constants';

const safeContactSelect = {
  id: true,
  contactName: true,
  phone: true,
  priority: true,
  isActive: true,
  relationship: true,
  createdAt: true,
  updatedAt: true,
  linkedUser: { select: { id: true, fullName: true, avatarUrl: true } },
} as const;

export const safeSosSelect = {
  id: true,
  actorUserId: true,
  clientRequestId: true,
  status: true,
  latitude: true,
  longitude: true,
  locationAccuracy: true,
  locationRecordedAt: true,
  note: true,
  pressedAt: true,
  latestLatitude: true,
  latestLongitude: true,
  latestAccuracy: true,
  latestRecordedAt: true,
  triggeredAt: true,
  resolvedAt: true,
  cancelledAt: true,
  handledAt: true,
  actor: { select: { id: true, fullName: true, avatarUrl: true } },
  sourceDevice: { select: { id: true, deviceName: true } },
  handler: { select: { id: true, fullName: true, avatarUrl: true } },
  resolver: { select: { id: true, fullName: true, avatarUrl: true } },
  recipients: { select: { recipientUserId: true } },
} as const satisfies Prisma.SosEventSelect;

/**
 * A recipient keeps access to an incident only while they still share an
 * active family with the actor as accepted members. Removal, leaving or
 * archiving revokes it.
 */
export function sharesActiveFamilyWith(userId: string) {
  return {
    family_members_family_members_user_idToprofiles: {
      some: {
        status: 'accepted',
        family: {
          status: 'active',
          members: { some: { userId, status: 'accepted' } },
        },
      },
    },
  } satisfies Prisma.ProfileWhereInput;
}

export function authorizedSosRecipients(eventId: string, actorUserId: string) {
  return {
    sosEventId: eventId,
    recipientUserId: { not: actorUserId },
    recipient: sharesActiveFamilyWith(actorUserId),
  } satisfies Prisma.SosRecipientWhereInput;
}

/**
 * SOS history rows the user may list: the SOS they sent, and the SOS that
 * alerted them from someone they still share an active family with (the same
 * rule as opening the SOS detail).
 */
export function sosHistoryScope(
  userId: string,
  scope: 'mine' | 'family' | 'all',
): Prisma.SosEventWhereInput {
  const mine = { actorUserId: userId } satisfies Prisma.SosEventWhereInput;
  const family = {
    actorUserId: { not: userId },
    recipients: { some: { recipientUserId: userId } },
    actor: sharesActiveFamilyWith(userId),
  } satisfies Prisma.SosEventWhereInput;
  if (scope === 'mine') return mine;
  if (scope === 'family') return family;
  return { OR: [mine, family] };
}

/** Retries a serializable SOS transaction that lost a write conflict. */
export async function withSosTransactionRetry<T>(
  work: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; attempt <= SOS_TRANSACTION_RETRY_LIMIT; attempt++) {
    try {
      return await work();
    } catch (error) {
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034';
      if (!retryable || attempt === SOS_TRANSACTION_RETRY_LIMIT) throw error;
    }
  }
  throw new Error('Unreachable SOS transaction retry state');
}

@Injectable()
export class SosRepository {
  constructor(private readonly prisma: PrismaService) {}

  createContact(ownerUserId: string, dto: CreateSosContactDto) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.contactUserId === ownerUserId)
        return { outcome: 'invalid_link' as const };
      const memberId = dto.contactUserId
        ? await this.findSharedAcceptedMembership(
            tx,
            ownerUserId,
            dto.contactUserId,
          )
        : null;
      if (dto.contactUserId && !memberId)
        return { outcome: 'invalid_link' as const };
      const duplicate = await tx.sosContact.findFirst({
        where: {
          ownerUserId,
          OR: [
            { phone: dto.phone },
            ...(dto.contactUserId
              ? [{ contactUserId: dto.contactUserId }]
              : []),
          ],
        },
        select: { id: true },
      });
      if (duplicate) return { outcome: 'duplicate' as const };
      const contact = await tx.sosContact.create({
        data: {
          ownerUserId,
          memberId,
          contactUserId: dto.contactUserId,
          contactName: dto.contactName,
          phone: dto.phone,
          priority: dto.priority,
          relationship: dto.relationship ?? null,
        },
        select: safeContactSelect,
      });
      return { outcome: 'created' as const, contact };
    });
  }

  async listContacts(ownerUserId: string, query: SosContactListQueryDto) {
    const where = {
      ownerUserId,
      ...(query.active === undefined ? {} : { isActive: query.active }),
    } satisfies Prisma.SosContactWhereInput;
    const [rows, total] = await Promise.all([
      this.prisma.sosContact.findMany({
        where,
        select: safeContactSelect,
        orderBy: [{ priority: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.sosContact.count({ where }),
    ]);
    return { rows, total };
  }

  updateContact(
    ownerUserId: string,
    contactId: string,
    dto: UpdateSosContactDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sosContact.findFirst({
        where: { id: contactId, ownerUserId },
        select: { id: true, phone: true, contactUserId: true },
      });
      if (!existing) return { outcome: 'not_found' as const };
      let contactUserId =
        dto.contactUserId === undefined
          ? existing.contactUserId
          : dto.contactUserId;
      if (contactUserId === ownerUserId)
        return { outcome: 'invalid_link' as const };
      const memberId = contactUserId
        ? await this.findSharedAcceptedMembership(
            tx,
            ownerUserId,
            contactUserId,
          )
        : null;
      if (contactUserId && !memberId) {
        if (dto.isActive !== false || dto.contactUserId !== undefined)
          return { outcome: 'invalid_link' as const };
        contactUserId = null;
      }
      const phone = dto.phone ?? existing.phone;
      const duplicate = await tx.sosContact.findFirst({
        where: {
          ownerUserId,
          id: { not: contactId },
          OR: [{ phone }, ...(contactUserId ? [{ contactUserId }] : [])],
        },
        select: { id: true },
      });
      if (duplicate) return { outcome: 'duplicate' as const };
      const contact = await tx.sosContact.update({
        where: { id: contactId },
        data: {
          contactName: dto.contactName,
          phone: dto.phone,
          contactUserId,
          memberId,
          priority: dto.priority,
          isActive: dto.isActive,
          relationship: dto.relationship,
          updatedAt: new Date(),
        },
        select: safeContactSelect,
      });
      return { outcome: 'updated' as const, contact };
    });
  }

  deleteContact(ownerUserId: string, contactId: string) {
    return this.prisma.sosContact.deleteMany({
      where: { id: contactId, ownerUserId },
    });
  }

  trigger(actorUserId: string, dto: TriggerSosDto, requestFingerprint: string) {
    return this.withTransactionRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`sos:${actorUserId}`}, 0))`,
          );
          const existing = await tx.sosEvent.findUnique({
            where: {
              actorUserId_clientRequestId: {
                actorUserId,
                clientRequestId: dto.clientRequestId,
              },
            },
            select: { ...safeSosSelect, requestFingerprint: true },
          });
          if (existing) {
            if (existing.requestFingerprint !== requestFingerprint) {
              return { outcome: 'idempotency_conflict' as const };
            }
            return { outcome: 'reused' as const, event: existing };
          }

          const active = await tx.sosEvent.findFirst({
            where: { actorUserId, status: 'active' },
            select: { id: true, clientRequestId: true },
          });
          if (active)
            return {
              outcome: 'already_active' as const,
              eventId: active.id,
              activeClientRequestId: active.clientRequestId,
            };

          if (dto.deviceId) {
            const device = await tx.device.findFirst({
              where: { id: dto.deviceId, userId: actorUserId, isActive: true },
              select: { id: true },
            });
            if (!device) return { outcome: 'invalid_device' as const };
          }

          const [current, memberships] = await Promise.all([
            // A phone-supplied emergency fix wins; the tracked current
            // location is only a fallback.
            dto.location
              ? null
              : tx.currentLocation.findUnique({
                  where: { userId: actorUserId },
                  select: {
                    locationId: true,
                    latitude: true,
                    longitude: true,
                    accuracy: true,
                    recordedAt: true,
                  },
                }),
            tx.familyMember.findMany({
              where: {
                userId: actorUserId,
                status: 'accepted',
                family: { status: 'active' },
              },
              select: { id: true, familyId: true },
              orderBy: { id: 'asc' },
            }),
          ]);
          const familyIds = memberships.map((item) => item.familyId);
          const familyRecipients: Array<{ userId: string }> = familyIds.length
            ? await tx.familyMember.findMany({
                where: {
                  familyId: { in: familyIds },
                  status: 'accepted',
                  family: { status: 'active' },
                },
                distinct: ['userId'],
                select: { userId: true },
              })
            : [];
          const linkedContacts = await tx.sosContact.findMany({
            where: {
              ownerUserId: actorUserId,
              isActive: true,
              contactUserId: { not: null },
            },
            select: { contactUserId: true },
          });

          const recipients = new Map<string, string>();
          recipients.set(actorUserId, 'actor');
          familyRecipients.forEach((item) =>
            recipients.set(
              item.userId,
              item.userId === actorUserId ? 'actor' : 'family',
            ),
          );
          const familyRecipientIds = new Set(
            familyRecipients.map((item) => item.userId),
          );
          linkedContacts.forEach((contact) => {
            if (
              contact.contactUserId &&
              familyRecipientIds.has(contact.contactUserId) &&
              contact.contactUserId !== actorUserId
            ) {
              recipients.set(contact.contactUserId, 'emergency_contact');
            }
          });

          const primaryMembership = memberships[0];
          const event = await tx.sosEvent.create({
            data: {
              actorUserId,
              clientRequestId: dto.clientRequestId,
              requestFingerprint,
              familyId: primaryMembership?.familyId,
              memberId: primaryMembership?.id,
              sourceDeviceId: dto.deviceId,
              ...(dto.location
                ? {
                    // Snapshot only: no history row, so it never leaks into
                    // location history or the Family Map.
                    latitude: dto.location.latitude,
                    longitude: dto.location.longitude,
                    locationAccuracy: dto.location.accuracy ?? null,
                    locationRecordedAt: dto.location.recordedAt,
                  }
                : {
                    sourceLocationId: current?.locationId,
                    latitude: current?.latitude,
                    longitude: current?.longitude,
                    locationAccuracy: current?.accuracy,
                    locationRecordedAt: current?.recordedAt,
                  }),
              note: dto.message,
              // A phone clock running ahead never puts the press after the
              // server received it.
              pressedAt:
                dto.pressedAt && dto.pressedAt.getTime() > Date.now()
                  ? new Date()
                  : dto.pressedAt,
              recipients: {
                create: [...recipients].map(([recipientUserId, source]) => ({
                  recipientUserId,
                  source,
                })),
              },
            },
            select: safeSosSelect,
          });
          return { outcome: 'created' as const, event };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  listHistory(
    userId: string,
    query: SosHistoryQueryDto,
    cursor?: SosHistoryCursor,
  ) {
    return this.prisma.sosEvent.findMany({
      where: {
        ...sosHistoryScope(userId, query.scope),
        ...(query.status ? { status: query.status } : {}),
        ...(cursor
          ? {
              OR: [
                { triggeredAt: { lt: cursor.triggeredAt } },
                { triggeredAt: cursor.triggeredAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: {
        ...safeSosSelect,
        // People texted who are not app users, for the "N người nhận" count.
        dispatches: {
          where: { channel: 'sms', kind: 'alert', targetUserId: null },
          select: { phone: true },
        },
      },
      orderBy: [{ triggeredAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  /** How many SOS of each status the history scope holds, all pages. */
  async countHistory(userId: string, scope: SosHistoryQueryDto['scope']) {
    const groups = await this.prisma.sosEvent.groupBy({
      by: ['status'],
      where: sosHistoryScope(userId, scope),
      _count: { _all: true },
    });
    const counts = { total: 0, active: 0, resolved: 0, cancelled: 0 };
    for (const group of groups) {
      const n = group._count._all;
      counts.total += n;
      if (group.status === 'active') counts.active += n;
      if (group.status === 'resolved') counts.resolved += n;
      if (group.status === 'cancelled') counts.cancelled += n;
    }
    return counts;
  }

  findAuthorized(userId: string, eventId: string) {
    return this.prisma.sosEvent.findFirst({
      where: {
        id: eventId,
        OR: [
          { actorUserId: userId },
          {
            recipients: { some: { recipientUserId: userId } },
            // A recipient keeps access (and so the location) only while
            // they still share an active family with the actor.
            actor: sharesActiveFamilyWith(userId),
          },
        ],
      },
      select: safeSosSelect,
    });
  }

  /** Recheck status after the scan. Recipient access is checked at write time. */
  findForRealtime(eventId: string) {
    return this.prisma.sosEvent.findUnique({
      where: { id: eventId, status: 'active' },
      select: safeSosSelect,
    });
  }

  /**
   * Active incidents triggered in [from, to) with a recipient (other than
   * the actor) who has no stored notification: the write after the
   * incident committed failed. The active-incident partial index and the
   * notification source key keep this cheap.
   */
  async listEventIdsMissingNotifications(
    from: Date,
    to: Date,
    limit: number,
    after?: string,
  ) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT e."id" FROM "public"."sos_events" AS e
      WHERE e."status" = 'active'
        AND e."triggered_at" >= ${from} AND e."triggered_at" < ${to}
        ${after ? Prisma.sql`AND e."id" > ${after}::uuid` : Prisma.empty}
        AND EXISTS (
          SELECT 1 FROM "public"."sos_recipients" AS r
          WHERE r."sos_event_id" = e."id"
            AND r."recipient_user_id" <> e."actor_user_id"
            AND NOT EXISTS (
              SELECT 1 FROM "public"."notifications" AS n
              WHERE n."recipient_user_id" = r."recipient_user_id"
                AND n."related_table" = ${NOTIFICATION_SOURCE_SOS_EVENT}
                AND n."related_id" = e."id"
            )
        )
      ORDER BY e."id"
      LIMIT ${limit}
    `;
    return rows.map((row) => row.id);
  }

  /**
   * Recipients (other than the actor) who may still see the incident,
   * resolved fresh so a removed member gets no further realtime events.
   */
  async listAuthorizedRecipientIds(eventId: string, actorUserId: string) {
    const rows = await this.prisma.sosRecipient.findMany({
      where: authorizedSosRecipients(eventId, actorUserId),
      select: { recipientUserId: true },
    });
    return rows.map((row) => row.recipientUserId);
  }

  /**
   * The actor refines the location of an active incident. The trigger
   * snapshot stays immutable; only a newer fix replaces `latest_*`.
   */
  updateLocation(
    actorUserId: string,
    eventId: string,
    location: UpdateSosLocationDto,
  ) {
    return this.withTransactionRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.sosEvent.findFirst({
            where: { id: eventId, actorUserId },
            select: safeSosSelect,
          });
          if (!existing) return { outcome: 'not_found' as const };
          if (existing.status !== 'active') {
            return {
              outcome: 'invalid_state' as const,
              currentStatus: existing.status,
            };
          }
          const current =
            existing.latestRecordedAt ?? existing.locationRecordedAt;
          if (current && location.recordedAt <= current) {
            return { outcome: 'stale' as const, event: existing };
          }
          const event = await tx.sosEvent.update({
            where: { id: eventId },
            data: {
              latestLatitude: location.latitude,
              latestLongitude: location.longitude,
              latestAccuracy: location.accuracy ?? null,
              latestRecordedAt: location.recordedAt,
              updatedAt: new Date(),
            },
            select: safeSosSelect,
          });
          return { outcome: 'updated' as const, event };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  /**
   * The sender ends their own SOS. A recipient who manages their care may
   * resolve it too, but not cancel it: the sender's phone may be lost.
   */
  transition(userId: string, eventId: string, target: SosStatus) {
    return this.withTransactionRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.sosEvent.findFirst({
            where:
              target === 'resolved'
                ? { id: eventId, ...sosHistoryScope(userId, 'all') }
                : { id: eventId, actorUserId: userId },
            select: safeSosSelect,
          });
          if (!existing) return { outcome: 'not_found' as const };
          const own = existing.actorUserId === userId;
          if (
            !own &&
            !(await this.mayResolveFor(tx, userId, existing.actorUserId))
          ) {
            return { outcome: 'forbidden' as const };
          }
          if (existing.status === target)
            return { outcome: 'unchanged' as const, event: existing };
          if (existing.status !== 'active') {
            return {
              outcome: 'invalid_state' as const,
              currentStatus: existing.status,
            };
          }
          const now = new Date();
          const event = await tx.sosEvent.update({
            where: { id: eventId },
            data: {
              status: target,
              resolvedAt: target === 'resolved' ? now : null,
              cancelledAt: target === 'cancelled' ? now : null,
              resolvedBy: own ? null : userId,
              updatedAt: now,
            },
            select: safeSosSelect,
          });
          return { outcome: 'updated' as const, event };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  async canResolve(
    userId: string,
    event: { status: string; actorUserId: string },
  ) {
    if (event.status !== 'active') return false;
    if (event.actorUserId === userId) return true;
    return this.mayResolveFor(this.prisma, userId, event.actorUserId);
  }

  /** Whether [userId] may end an SOS that [actorUserId] sent. */
  private async mayResolveFor(
    db: Prisma.TransactionClient,
    userId: string,
    actorUserId: string,
  ) {
    const guardians = await findGuardianUserIds(db, actorUserId, {
      alertsOnly: true,
    });
    return guardians.includes(userId);
  }

  private async findSharedAcceptedMembership(
    tx: Prisma.TransactionClient,
    ownerUserId: string,
    contactUserId: string,
  ) {
    const membership = await tx.familyMember.findFirst({
      where: {
        userId: ownerUserId,
        status: 'accepted',
        family: {
          status: 'active',
          members: {
            some: { userId: contactUserId, status: 'accepted' },
          },
        },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return membership?.id ?? null;
  }

  private withTransactionRetry<T>(work: () => Promise<T>): Promise<T> {
    return withSosTransactionRetry(work);
  }
}
