import { Injectable } from '@nestjs/common';
import { getAgeInVietnam } from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { findCareManagerUserIds } from '../families/care-scope.util';
import { SosDispatchInput } from './dto/sos.dto';
import { NOTIFICATION_SOURCE_SOS_EVENT } from '../notifications/notifications.constants';
import {
  SOS_SMS_FAMILY_LIMIT,
  SOS_SMS_MAX_AGE,
  SOS_SMS_MIN_AGE,
  SosAlertTargetKind,
} from './sos.constants';
import { dialablePhone, phoneKey } from './sos-phone.util';
import {
  safeSosSelect,
  sharesActiveFamilyWith,
  withSosTransactionRetry,
} from './sos.repository';

/** Who the victim's phone texts and calls, in order. Never a birth date. */
export interface SosAlertTarget {
  kind: SosAlertTargetKind;
  name: string;
  /** Dialable form (`+84…`). */
  phone: string;
  userId: string | null;
  sosContactId: string | null;
  priority: number | null;
  age: number | null;
  /** The member can manage this user's care. */
  canManage: boolean;
  /** SOS contacts are called (2 rounds); everyone gets the SMS. */
  call: boolean;
  sms: boolean;
}

export const safeDispatchSelect = {
  id: true,
  channel: true,
  kind: true,
  round: true,
  phone: true,
  simSlot: true,
  status: true,
  errorCategory: true,
  attemptedAt: true,
  targetUser: { select: { id: true, fullName: true } },
  sosContact: { select: { id: true, contactName: true } },
} as const;

/**
 * Ordered SMS/call targets of [userId] (docs/sos-multichannel-alerts-plan.md
 * section 2.1): active SOS contacts by priority, then up to 5 accepted
 * family members aged 18–60 with a phone. Managers of the user come first,
 * then join order; a member without a birth date comes after those with one.
 * Duplicate numbers and the user themself are dropped.
 */
export async function loadAlertTargets(
  db: Prisma.TransactionClient,
  userId: string,
  now: Date = new Date(),
): Promise<SosAlertTarget[]> {
  const [contacts, memberships] = await Promise.all([
    db.sosContact.findMany({
      where: { ownerUserId: userId, isActive: true },
      select: {
        id: true,
        contactName: true,
        phone: true,
        priority: true,
        contactUserId: true,
      },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    }),
    db.familyMember.findMany({
      where: { userId, status: 'accepted', family: { status: 'active' } },
      select: { id: true, familyId: true },
      orderBy: { id: 'asc' },
    }),
  ]);

  const seenPhones = new Set<string>();
  const seenUsers = new Set<string>([userId]);
  const targets: SosAlertTarget[] = [];
  for (const contact of contacts) {
    const key = phoneKey(contact.phone);
    const phone = dialablePhone(contact.phone);
    if (!key || !phone || seenPhones.has(key)) continue;
    seenPhones.add(key);
    if (contact.contactUserId) seenUsers.add(contact.contactUserId);
    targets.push({
      kind: 'sos_contact',
      name: contact.contactName,
      phone,
      userId: contact.contactUserId,
      sosContactId: contact.id,
      priority: contact.priority,
      age: null,
      canManage: false,
      call: true,
      sms: true,
    });
  }
  if (memberships.length === 0) return targets;

  const managerIds = new Set<string>();
  for (const membership of memberships) {
    const ids = await findCareManagerUserIds(db, membership.familyId, {
      memberId: membership.id,
      userId,
    });
    ids.forEach((id) => managerIds.add(id));
  }
  const members = await db.familyMember.findMany({
    where: {
      familyId: { in: memberships.map((item) => item.familyId) },
      status: 'accepted',
      family: { status: 'active' },
      userId: { not: userId },
    },
    select: {
      userId: true,
      displayName: true,
      acceptedAt: true,
      profile: {
        select: { fullName: true, phoneNumber: true, dateOfBirth: true },
      },
    },
    orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
  });

  const candidates = members
    .map((member, index) => ({
      member,
      index,
      age: getAgeInVietnam(member.profile.dateOfBirth, now),
      canManage: managerIds.has(member.userId),
    }))
    .filter(
      ({ age }) =>
        age === null || (age >= SOS_SMS_MIN_AGE && age <= SOS_SMS_MAX_AGE),
    )
    .sort(
      (a, b) =>
        Number(b.canManage) - Number(a.canManage) ||
        Number(a.age === null) - Number(b.age === null) ||
        a.index - b.index,
    );

  let familyCount = 0;
  for (const { member, age, canManage } of candidates) {
    if (familyCount >= SOS_SMS_FAMILY_LIMIT) break;
    if (seenUsers.has(member.userId)) continue;
    const key = phoneKey(member.profile.phoneNumber);
    const phone = dialablePhone(member.profile.phoneNumber);
    if (!key || !phone || seenPhones.has(key)) continue;
    seenUsers.add(member.userId);
    seenPhones.add(key);
    familyCount++;
    targets.push({
      kind: 'family_member',
      name:
        member.displayName ?? member.profile.fullName ?? 'Thành viên gia đình',
      phone,
      userId: member.userId,
      sosContactId: null,
      priority: null,
      age,
      canManage,
      call: false,
      sms: true,
    });
  }
  return targets;
}

@Injectable()
export class SosAlertsRepository {
  constructor(private readonly prisma: PrismaService) {}

  listAlertTargets(userId: string) {
    return this.prisma.$transaction((tx) => loadAlertTargets(tx, userId));
  }

  /**
   * Stores what the actor's phone reported. Only numbers that are current
   * alert targets are kept; one row per attempt, and a later report of the
   * same attempt (e.g. SIM 2 after SIM 1 failed) replaces an older one.
   * Returns the alert SMS that newly failed towards a SafeNet user while the
   * incident is active, so they can be told over push instead.
   */
  recordDispatches(
    actorUserId: string,
    eventId: string,
    items: SosDispatchInput[],
  ) {
    return withSosTransactionRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const event = await tx.sosEvent.findFirst({
            where: { id: eventId, actorUserId },
            select: { id: true, status: true },
          });
          if (!event) return { outcome: 'not_found' as const };

          const targets = await loadAlertTargets(tx, actorUserId);
          const byKey = new Map(
            targets.map((target) => [phoneKey(target.phone), target]),
          );
          let ignored = 0;
          const failedSmsDispatchIds: string[] = [];
          for (const item of items) {
            const key = phoneKey(item.phone);
            const target = key ? byKey.get(key) : undefined;
            if (!target) {
              ignored++;
              continue;
            }
            const attempt = {
              sosEventId: event.id,
              channel: item.channel,
              kind: item.kind,
              phone: target.phone,
              round: item.round,
            };
            const existing = await tx.sosDispatch.findUnique({
              where: { sosEventId_channel_kind_phone_round: attempt },
              select: { id: true, status: true, attemptedAt: true },
            });
            if (existing && existing.attemptedAt > item.attemptedAt) continue;
            const data = {
              status: item.status,
              simSlot: item.simSlot ?? null,
              errorCategory: item.errorCategory ?? null,
              attemptedAt: item.attemptedAt,
              targetUserId: target.userId,
              sosContactId: target.sosContactId,
            };
            const row = existing
              ? await tx.sosDispatch.update({
                  where: { id: existing.id },
                  data: { ...data, updatedAt: new Date() },
                  select: { id: true },
                })
              : await tx.sosDispatch.create({
                  data: { ...attempt, ...data },
                  select: { id: true },
                });
            if (
              event.status === 'active' &&
              item.channel === 'sms' &&
              item.kind === 'alert' &&
              item.status === 'failed' &&
              existing?.status !== 'failed' &&
              target.userId
            ) {
              failedSmsDispatchIds.push(row.id);
            }
          }
          const dispatches = await tx.sosDispatch.findMany({
            where: { sosEventId: event.id },
            select: safeDispatchSelect,
            orderBy: [{ attemptedAt: 'asc' }, { id: 'asc' }],
          });
          return {
            outcome: 'recorded' as const,
            dispatches,
            ignored,
            failedSmsDispatchIds,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  listDispatches(eventId: string) {
    return this.prisma.sosDispatch.findMany({
      where: { sosEventId: eventId },
      select: safeDispatchSelect,
      orderBy: [{ attemptedAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Read audit outcomes only, restricted to recipients still authorized now. */
  listPushDeliveries(eventId: string, recipientIds: string[]) {
    return this.prisma.notification.findMany({
      where: {
        related_table: NOTIFICATION_SOURCE_SOS_EVENT,
        related_id: eventId,
        recipient_user_id: { in: recipientIds },
      },
      select: {
        recipient_user_id: true,
        created_at: true,
        profiles_notifications_recipient_user_idToprofiles: {
          select: { fullName: true },
        },
        deliveries: {
          select: { status: true, sentAt: true, lastAttemptAt: true },
        },
      },
    });
  }

  /**
   * A recipient who still shares an active family with the actor says
   * "Đã nhận, đang xử lý". Set once; a second press returns the incident
   * as it is (possibly acknowledged by someone else).
   */
  acknowledge(userId: string, eventId: string) {
    return withSosTransactionRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.sosEvent.findFirst({
            where: {
              id: eventId,
              actorUserId: { not: userId },
              recipients: { some: { recipientUserId: userId } },
              actor: sharesActiveFamilyWith(userId),
            },
            select: safeSosSelect,
          });
          if (!existing) return { outcome: 'not_found' as const };
          if (existing.handledAt)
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
            data: { handledBy: userId, handledAt: now, updatedAt: now },
            select: safeSosSelect,
          });
          return { outcome: 'acknowledged' as const, event };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }
}
