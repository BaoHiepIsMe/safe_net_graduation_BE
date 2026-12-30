import { Injectable } from '@nestjs/common';
import { inAlertWindow, scheduleSelect } from '../geofences/geofence-schedule';
import {
  minorBirthDateCutoff,
  isEffectiveCareRecipient,
} from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { REMINDER_CONFIRM_WINDOW_MS } from '../reminders/reminders.constants';
import {
  findCareManagerUserIds,
  isWithinHiredScope,
} from '../families/care-scope.util';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  NotificationCursor,
  NotificationListQueryDto,
} from './dto/notification.dto';
import {
  NOTIFICATION_SOURCE_CALL,
  NOTIFICATION_SOURCE_FALL_EVENT,
  NOTIFICATION_SOURCE_GEOFENCE_EVENT,
  NOTIFICATION_SOURCE_LOCATION_SIGNAL,
  NOTIFICATION_SOURCE_REMINDER_LOG,
  NOTIFICATION_SOURCE_MESSAGE,
  NOTIFICATION_SOURCE_SIM_BALANCE_CHECK,
  NOTIFICATION_SOURCE_SOS_DISPATCH,
  NOTIFICATION_SOURCE_SOS_EVENT,
  NOTIFICATION_TRANSACTION_RETRY_LIMIT,
  NotificationType,
} from './notifications.constants';
import { authorizedSosRecipients } from '../sos/sos.repository';
import type { KinshipCode } from '../families/kinship/kinship.codes';
import {
  kinshipWordsFor,
  nameWithKinship,
} from '../families/kinship/kinship-words';
import { openFallRecipients } from './fall-recipients';
import { sosAlertMessage } from './sos-alert-message';
import { notificationSettings, recipientText } from './notification-text';
import {
  type DeliveryLane,
  claimDueDeliveries,
  RetryNotification,
  staleReason,
} from './delivery-retry';

import { safeNotificationSelect } from './notification-select';
import { geofenceExitDetail } from './geofence-exit-detail';
import { SIM_BALANCE_LOW_THRESHOLD_VND } from '../sim-balance/sim-balance.constants';
import {
  createMemberTurningAdultNotifications,
  createProfileTurnedAdultNotification,
  listAgeMilestoneCandidates,
} from './age-milestone-notifications';
import {
  createDobChangeDecidedNotifications,
  createDobChangeRequestedNotifications,
} from './dob-change-notifications';
import { createDeviceChangedNotifications } from './device-changed-notifications';

export { safeNotificationSelect };

/**
 * Chat messages and incoming calls only produce a push (FCM); in the app they
 * are surfaced by chat/call UI instead of the notification center.
 */
const HIDE_NON_CENTER_TYPES: Prisma.NotificationWhereInput = {
  notification_type: { notIn: ['message', 'call_incoming'] },
};

const pendingDeliverySelect = {
  id: true,
  attemptCount: true,
  device: {
    select: { id: true, userId: true, fcmToken: true, isActive: true },
  },
  notification: {
    select: {
      id: true,
      title: true,
      message: true,
      notification_type: true,
      recipient_user_id: true,
      sender_user_id: true,
      related_id: true,
      metadata: true,
      profiles_notifications_recipient_user_idToprofiles: {
        select: {
          UserSetting: {
            select: {
              pushNotificationsEnabled: true,
              mutedPushCategories: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.NotificationDeliverySelect;

const retryDeliverySelect = {
  ...pendingDeliverySelect,
  notification: {
    select: {
      ...pendingDeliverySelect.notification.select,
      recipient_user_id: true,
      related_table: true,
      related_id: true,
      is_read: true,
      received_at: true,
      created_at: true,
    },
  },
} satisfies Prisma.NotificationDeliverySelect;

@Injectable()
export class NotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  // Derive priority from current roles, never from a client-supplied flag.
  async canInterruptForCare(
    userId: string,
    type: string,
    actorId?: string | null,
    eventId?: string | null,
  ) {
    if (type !== 'sos_alert' && type !== 'fall_detected') return false;
    const adult = await this.prisma.profile.findFirst({
      where: {
        id: userId,
        OR: [
          { dateOfBirth: null },
          { dateOfBirth: { lte: minorBirthDateCutoff() } },
        ],
      },
      select: { id: true },
    });
    if (!adult) return false;
    if (type === 'fall_detected') {
      if (!eventId) return false;
      const fall = await openFallRecipients(this.prisma, eventId);
      return fall?.managerUserIds.has(userId) ?? false;
    }
    if (!actorId || actorId === userId) return false;
    const memberships = await this.prisma.familyMember.findMany({
      where: {
        userId: actorId,
        status: 'accepted',
        family: { status: 'active' },
      },
      select: { id: true, familyId: true },
    });
    for (const m of memberships) {
      const managers = await findCareManagerUserIds(this.prisma, m.familyId, {
        memberId: m.id,
        userId: actorId,
      });
      if (managers.includes(userId)) return true;
    }
    return false;
  }

  /**
   * What the subject is to each family member, read before the alert's
   * transaction. Only a nicer name: a failure leaves the plain name and
   * never holds an alert back.
   */
  private async kinshipWords(
    subject: () => Promise<{
      userId?: string | null;
      memberId?: string | null;
    }>,
  ) {
    try {
      return await kinshipWordsFor(this.prisma, await subject());
    } catch {
      return new Map<string, KinshipCode>();
    }
  }

  /**
   * Runs [work] in a serializable transaction, retrying a serialization
   * failure (P2034). Every caller re-checks what already exists, so a retry
   * never duplicates a notification; without it a contended SOS or fall alert
   * would be lost after its event had committed.
   */
  private async serializable<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (
      let attempt = 1;
      attempt <= NOTIFICATION_TRANSACTION_RETRY_LIMIT;
      attempt++
    ) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034';
        if (!retryable || attempt === NOTIFICATION_TRANSACTION_RETRY_LIMIT) {
          throw error;
        }
      }
    }
    throw new Error('Unreachable notification transaction retry state');
  }

  async createFromGeofenceEvent(eventId: string) {
    const words = await this.kinshipWords(async () => ({
      memberId: (
        await this.prisma.geofenceEvent.findUnique({
          where: { id: eventId },
          select: { member_id: true },
        })
      )?.member_id,
    }));
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:${eventId}`}, 0))`,
      );
      const event = await tx.geofenceEvent.findFirst({
        where: {
          id: eventId,
          event_type: { in: ['enter', 'exit'] },
          Family: { status: 'active' },
          // Zone alerts go to the people who canManage the member; the
          // member's own sharing, visibility and exit-alert switches cannot
          // silence them.
          FamilyMember: { status: 'accepted' },
          Geofence: { is_active: true },
        },
        select: {
          id: true,
          family_id: true,
          member_id: true,
          event_type: true,
          detected_at: true,
          Location: { select: { batteryLevel: true } },
          Geofence: { select: { id: true, name: true, ...scheduleSelect } },
          FamilyMember: {
            select: {
              userId: true,
              displayName: true,
              profile: { select: { fullName: true } },
            },
          },
        },
      });
      if (!event || !inAlertWindow(event.Geofence, event.detected_at))
        return [];

      const assignment = await tx.geofenceMember.findFirst({
        where: {
          family_id: event.family_id,
          geofence_id: event.Geofence.id,
          member_id: event.member_id,
        },
        select: { notify_on_enter: true, notify_on_exit: true },
      });
      if (
        !assignment ||
        (event.event_type === 'enter'
          ? !assignment.notify_on_enter
          : !assignment.notify_on_exit)
      ) {
        return [];
      }

      const managerUserIds = await findCareManagerUserIds(
        tx,
        event.family_id,
        { memberId: event.member_id, userId: event.FamilyMember.userId },
        { alertsOnly: true },
      );
      if (managerUserIds.length === 0) return [];

      const recipients = await tx.familyMember.findMany({
        where: {
          familyId: event.family_id,
          status: 'accepted',
          family: { status: 'active' },
          userId: { in: managerUserIds },
        },
        distinct: ['userId'],
        select: {
          userId: true,
          profile: {
            select: {
              UserSetting: notificationSettings,
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
            },
          },
        },
      });

      const type: NotificationType =
        event.event_type === 'enter' ? 'geofence_enter' : 'geofence_exit';
      const name =
        event.FamilyMember.displayName ?? event.FamilyMember.profile.fullName;
      const displayName = name ?? 'Thành viên gia đình';
      const entering = event.event_type === 'enter';
      const transitionText = event.event_type === 'enter' ? 'đã vào' : 'đã rời';
      const battery = event.Location?.batteryLevel ?? null;
      // "Rời lúc 16:45 · Pin 78%" after the sentence of an exit.
      const exitDetail = (english: boolean) =>
        entering
          ? ''
          : `. ${geofenceExitDetail(event.detected_at, battery, english)}`;
      const created = [];
      for (const recipient of recipients) {
        const word = words.get(recipient.userId);
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: recipient.userId,
              related_table: NOTIFICATION_SOURCE_GEOFENCE_EVENT,
              related_id: event.id,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const notification = await tx.notification.create({
          data: {
            family_id: event.family_id,
            recipient_user_id: recipient.userId,
            sender_user_id: event.FamilyMember.userId,
            notification_type: type,
            ...recipientText(recipient.profile.UserSetting?.language, {
              title: entering ? 'Đã vào vùng an toàn' : 'Đã rời vùng an toàn',
              message: `${name ? nameWithKinship(name, word, false) : displayName} ${transitionText} ${event.Geofence.name}${exitDetail(false)}`,
              english: {
                title: entering ? 'Entered a safe zone' : 'Left a safe zone',
                message: `${name ? nameWithKinship(name, word, true) : 'A family member'} ${entering ? 'entered' : 'left'} ${event.Geofence.name}${exitDetail(true)}`,
              },
            }),
            related_table: NOTIFICATION_SOURCE_GEOFENCE_EVENT,
            related_id: event.id,
            metadata: {
              geofenceId: event.Geofence.id,
              geofenceName: event.Geofence.name,
              memberId: event.member_id,
              transition: event.event_type,
              occurredAt: event.detected_at.toISOString(),
              ...(battery === null ? {} : { batteryLevel: battery }),
            },
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          recipient.profile.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && recipient.profile.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: recipient.profile.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({ notification, recipientUserId: recipient.userId });
      }
      return created;
    });
  }

  /**
   * A fall that is still `detected` alerts care managers. Phone falls (no
   * SOS reached the server): the care recipient's managers. Camera falls:
   * the managers of the member, or, when the camera could not tell who fell,
   * of every accepted member it watches (camera members were chosen on
   * purpose, so they need not be care recipients). A phone fall during an
   * earlier SOS alerts whoever that SOS alerted. Idempotent per recipient
   * and fall.
   */
  async createFromFallEvent(fallEventId: string) {
    const words = await this.kinshipWords(async () => ({
      memberId: (
        await this.prisma.fallEvent.findUnique({
          where: { id: fallEventId },
          select: { member_id: true },
        })
      )?.member_id,
    }));
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:fall:${fallEventId}`}, 0))`,
      );
      await tx.$queryRaw`SELECT 1 FROM "public"."fall_events" WHERE id = ${fallEventId}::uuid FOR SHARE`;
      const current = await openFallRecipients(tx, fallEventId);
      if (!current) return [];
      const { event, recipientUserIds, fallViewerIds, earlierSosId } = current;
      if (recipientUserIds.size === 0) return [];

      const recipients = await tx.familyMember.findMany({
        where: {
          familyId: event.family_id,
          status: 'accepted',
          family: { status: 'active' },
          userId: { in: [...recipientUserIds] },
        },
        distinct: ['userId'],
        select: {
          userId: true,
          profile: {
            select: {
              UserSetting: notificationSettings,
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
            },
          },
        },
      });

      // A camera detects a fall, not the person's identity. Even a single
      // monitored member is only an assignment, not a positive identification.
      const camera = event.Camera?.name
        ? `Camera ${event.Camera.name}`
        : 'Camera';
      const name =
        event.FamilyMember?.displayName ?? event.FamilyMember?.profile.fullName;
      const created = [];
      for (const recipient of recipients) {
        // "Hoa (Bà nội)": the word is what the fallen member is to this
        // recipient (docs/family_kinship_plan.md, section 8).
        const word = words.get(recipient.userId);
        const englishMessage =
          event.source_type === 'camera'
            ? `${camera} detected a possible fall. Check now.`
            : `${name ? nameWithKinship(name, word, true) : 'A family member'} may have fallen ${earlierSosId ? 'while an earlier SOS was still open' : 'and could not send an SOS'}. Contact them now.`;
        const message =
          event.source_type === 'camera'
            ? `${camera} thấy có người có thể vừa bị té ngã. Hãy kiểm tra ngay.`
            : `${name ? nameWithKinship(name, word, false) : 'Thành viên gia đình'} có thể vừa bị té ngã ${earlierSosId ? 'khi SOS trước đó còn mở' : 'và chưa gửi được SOS'}. Hãy liên lạc ngay.`;
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: recipient.userId,
              related_table: NOTIFICATION_SOURCE_FALL_EVENT,
              related_id: event.id,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const notification = await tx.notification.create({
          data: {
            family_id: event.family_id,
            recipient_user_id: recipient.userId,
            sender_user_id: event.FamilyMember?.userId ?? null,
            notification_type: 'fall_detected',
            ...recipientText(recipient.profile.UserSetting?.language, {
              title: 'Phát hiện té ngã',
              message,
              english: { title: 'Fall detected', message: englishMessage },
            }),
            related_table: NOTIFICATION_SOURCE_FALL_EVENT,
            related_id: event.id,
            metadata: {
              // Others may open the SOS, not the member's falls.
              ...(fallViewerIds.has(recipient.userId)
                ? { fallEventId: event.id }
                : {}),
              ...(earlierSosId ? { sosEventId: earlierSosId } : {}),
              memberId: event.member_id,
              cameraId: event.camera_id,
              occurredAt: (event.detected_at ?? new Date()).toISOString(),
            },
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          recipient.profile.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && recipient.profile.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: recipient.profile.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({ notification, recipientUserId: recipient.userId });
      }
      return created;
    });
  }

  /**
   * Tells the family that [input.userId]'s phone went silent. One notification
   * per recipient per silence: the key is the last location id, which changes
   * as soon as the phone reports again.
   */
  async createFromSignalLoss(input: {
    userId: string;
    locationId: string;
    reason: 'no_connection' | 'no_location';
    silentMinutes: number;
    lastLocationAt: Date;
    lastSeenAt: Date;
    latitude: number;
    longitude: number;
  }) {
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:signal:${input.locationId}`}, 0))`,
      );
      const owner = await tx.userSetting.findUnique({
        where: { userId: input.userId },
        select: {
          locationSharingEnabled: true,
          notifyOnSignalLost: true,
          locationVisibility: true,
        },
      });
      const ownerMemberships = await tx.familyMember.findMany({
        where: {
          userId: input.userId,
          status: 'accepted',
          family: { status: 'active' },
        },
        select: {
          id: true,
          familyId: true,
          displayName: true,
          isCareRecipient: true,
          locationSharingEnabled: true,
          profile: { select: { fullName: true, dateOfBirth: true } },
        },
      });
      if (ownerMemberships.length === 0) return [];
      const allowedViewers =
        owner?.locationVisibility === 'selected'
          ? new Set(
              (
                await tx.locationShareViewer.findMany({
                  where: { ownerUserId: input.userId },
                  select: { viewerUserId: true },
                })
              ).map((v) => v.viewerUserId),
            )
          : null;

      // Per family: a care recipient's care managers are always told (their
      // own switches cannot silence it); anyone else follows their sharing,
      // notifyOnSignalLost and visibility settings.
      const allowedByFamily = new Map<string, Set<string> | null>();
      for (const membership of ownerMemberships) {
        if (isEffectiveCareRecipient(membership)) {
          allowedByFamily.set(
            membership.familyId,
            new Set(
              await findCareManagerUserIds(
                tx,
                membership.familyId,
                { memberId: membership.id, userId: input.userId },
                { alertsOnly: true },
              ),
            ),
          );
        } else if (
          owner?.locationSharingEnabled &&
          owner.notifyOnSignalLost &&
          membership.locationSharingEnabled
        ) {
          allowedByFamily.set(membership.familyId, allowedViewers);
        }
      }
      if (allowedByFamily.size === 0) return [];

      const candidates = await tx.familyMember.findMany({
        where: {
          familyId: { in: [...allowedByFamily.keys()] },
          status: 'accepted',
          userId: { not: input.userId },
          family: { status: 'active' },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          userId: true,
          familyId: true,
          canViewLocation: true,
          receivesAlerts: true,
          isHired: true,
          family: { select: { ownerUserId: true } },
          careScopes: { select: { targetMemberId: true } },
          profile: {
            select: {
              UserSetting: notificationSettings,
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
            },
          },
        },
      });
      const seenUserIds = new Set<string>();
      const recipients = candidates.filter((candidate) => {
        const subject = ownerMemberships.find(
          (m) => m.familyId === candidate.familyId,
        );
        if (
          !subject ||
          candidate.receivesAlerts === false ||
          !isWithinHiredScope(candidate, subject.id)
        )
          return false;
        const allowed = allowedByFamily.get(candidate.familyId);
        if (allowed === undefined) return false;
        if (allowed !== null && !allowed.has(candidate.userId)) return false;
        if (seenUserIds.has(candidate.userId)) return false;
        seenUserIds.add(candidate.userId);
        return true;
      });

      const memberName =
        ownerMemberships[0].displayName ?? ownerMemberships[0].profile.fullName;
      const name = memberName ?? 'Thành viên gia đình';
      const who = memberName ?? 'A family member';
      const message =
        input.reason === 'no_connection'
          ? `${name} đã khoảng ${input.silentMinutes} phút không gửi vị trí. Có thể điện thoại đã tắt, hết mạng hoặc ứng dụng bị đóng.`
          : `${name} đang mở ứng dụng nhưng không lấy được vị trí. Có thể đã tắt GPS hoặc thu hồi quyền vị trí.`;
      const created = [];
      for (const recipient of recipients) {
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: recipient.userId,
              related_table: NOTIFICATION_SOURCE_LOCATION_SIGNAL,
              related_id: input.locationId,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const memberId = ownerMemberships.find(
          (m) => m.familyId === recipient.familyId,
        )?.id;
        const notification = await tx.notification.create({
          data: {
            family_id: recipient.familyId,
            recipient_user_id: recipient.userId,
            sender_user_id: input.userId,
            notification_type: 'location_signal_lost',
            ...recipientText(recipient.profile.UserSetting?.language, {
              title: 'Mất tín hiệu vị trí',
              message,
              english: {
                title: 'Location signal lost',
                message:
                  input.reason === 'no_connection'
                    ? `${who} has not shared a location for about ${input.silentMinutes} min. The phone may be off or offline, or the app closed.`
                    : `${who} has the app open but location is unavailable. GPS or location permissions may be off.`,
              },
            }),
            related_table: NOTIFICATION_SOURCE_LOCATION_SIGNAL,
            related_id: input.locationId,
            metadata: {
              memberId,
              reason: input.reason,
              lastLocationAt: input.lastLocationAt.toISOString(),
              lastSeenAt: input.lastSeenAt.toISOString(),
              ...(recipient.canViewLocation === false
                ? {}
                : { latitude: input.latitude, longitude: input.longitude }),
            },
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          recipient.profile.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && recipient.profile.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: recipient.profile.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({ notification, recipientUserId: recipient.userId });
      }
      return created;
    });
  }

  async createFromSosEvent(eventId: string) {
    const words = await this.kinshipWords(async () => ({
      userId: (
        await this.prisma.sosEvent.findUnique({
          where: { id: eventId },
          select: { actorUserId: true },
        })
      )?.actorUserId,
    }));
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:sos:${eventId}`}, 0))`,
      );
      // Keep a concurrent resolve/cancel from overtaking the notification write.
      await tx.$queryRaw`SELECT 1 FROM "public"."sos_events" WHERE id = ${eventId}::uuid FOR SHARE`;
      const event = await tx.sosEvent.findUnique({
        where: { id: eventId },
        select: {
          id: true,
          status: true,
          actorUserId: true,
          triggeredAt: true,
          pressedAt: true,
          actor: { select: { fullName: true } },
        },
      });
      if (event?.status !== 'active') return [];

      const recipients = await tx.sosRecipient.findMany({
        where: authorizedSosRecipients(event.id, event.actorUserId),
        select: {
          recipientUserId: true,
          recipient: {
            select: {
              UserSetting: notificationSettings,
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
            },
          },
        },
      });
      const created = [];
      for (const recipient of recipients) {
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: recipient.recipientUserId,
              related_table: NOTIFICATION_SOURCE_SOS_EVENT,
              related_id: event.id,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const english = recipient.recipient.UserSetting?.language === 'en';
        const displayName = event.actor.fullName
          ? nameWithKinship(
              event.actor.fullName,
              words.get(recipient.recipientUserId),
              english,
            )
          : english
            ? 'A family member'
            : 'Một thành viên gia đình';
        const notification = await tx.notification.create({
          data: {
            recipient_user_id: recipient.recipientUserId,
            sender_user_id: event.actorUserId,
            notification_type: 'sos_alert',
            title: english ? 'Emergency SOS' : 'SOS khẩn cấp',
            message: sosAlertMessage(
              displayName,
              event.pressedAt,
              event.triggeredAt,
              english,
            ),
            related_table: NOTIFICATION_SOURCE_SOS_EVENT,
            related_id: event.id,
            metadata: {
              sosEventId: event.id,
              occurredAt: event.triggeredAt.toISOString(),
              pressedAt: event.pressedAt?.toISOString() ?? null,
            },
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          recipient.recipient.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && recipient.recipient.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: recipient.recipient.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({
          notification,
          recipientUserId: recipient.recipientUserId,
        });
      }
      return created;
    });
  }

  /**
   * The victim's phone could not text a SafeNet user (no credit, no signal):
   * tell that user over push instead, while the SOS is still active and they
   * still share an active family with the victim. One per failed attempt.
   */
  async createFromSosDispatchFailures(dispatchIds: string[]) {
    if (dispatchIds.length === 0) return [];
    return this.serializable(async (tx) => {
      const dispatches = await tx.sosDispatch.findMany({
        where: {
          id: { in: dispatchIds },
          channel: 'sms',
          status: 'failed',
          targetUserId: { not: null },
          sosEvent: { status: 'active' },
        },
        select: {
          id: true,
          targetUserId: true,
          sosEvent: {
            select: {
              id: true,
              actorUserId: true,
              actor: { select: { fullName: true } },
            },
          },
          targetUser: {
            select: {
              UserSetting: notificationSettings,
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
              family_members_family_members_user_idToprofiles: {
                where: { status: 'accepted', family: { status: 'active' } },
                select: { familyId: true },
              },
            },
          },
        },
      });
      const created = [];
      for (const dispatch of dispatches) {
        const target = dispatch.targetUser;
        const recipientUserId = dispatch.targetUserId;
        if (!target || !recipientUserId) continue;
        const event = dispatch.sosEvent;
        if (recipientUserId === event.actorUserId) continue;
        const sharedFamily = await tx.familyMember.findFirst({
          where: {
            userId: event.actorUserId,
            status: 'accepted',
            family: { status: 'active' },
            familyId: {
              in: target.family_members_family_members_user_idToprofiles.map(
                (item) => item.familyId,
              ),
            },
          },
          select: { familyId: true },
        });
        if (!sharedFamily) continue;
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: recipientUserId,
              related_table: NOTIFICATION_SOURCE_SOS_DISPATCH,
              related_id: dispatch.id,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const displayName = event.actor.fullName ?? 'Một thành viên gia đình';
        const notification = await tx.notification.create({
          data: {
            family_id: sharedFamily.familyId,
            recipient_user_id: recipientUserId,
            sender_user_id: event.actorUserId,
            notification_type: 'sos_sms_failed',
            ...recipientText(target.UserSetting?.language, {
              title: 'Không gửi được SMS SOS',
              message: `SMS báo SOS từ máy ${displayName} không gửi được tới bạn. Hãy mở SafeNet xem vị trí và đến ngay.`,
              english: {
                title: 'SOS text message failed',
                message: `The SOS text from ${event.actor.fullName ?? 'a family member'} could not reach you. Open SafeNet to see their location and go there now.`,
              },
            }),
            related_table: NOTIFICATION_SOURCE_SOS_DISPATCH,
            related_id: dispatch.id,
            metadata: { sosEventId: event.id, dispatchId: dispatch.id },
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          target.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && target.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: target.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({ notification, recipientUserId });
      }
      return created;
    });
  }

  /**
   * The morning SIM check found a low balance, or failed two mornings in a
   * row: tell the people who manage this user's care (in any shared active
   * family), or the user themself when nobody does. Once per recipient and
   * check.
   */
  async createFromSimBalanceCheck(checkId: string) {
    return this.serializable(async (tx) => {
      const check = await tx.simBalanceCheck.findUnique({
        where: { id: checkId },
        select: {
          id: true,
          userId: true,
          status: true,
          balanceVnd: true,
          checkedOn: true,
          checkedAt: true,
          simSlot: true,
          carrierName: true,
          ussdCode: true,
          device: { select: { deviceName: true } },
          user: { select: { fullName: true } },
        },
      });
      if (!check || check.status === 'ok') return [];

      const memberships = await tx.familyMember.findMany({
        where: {
          userId: check.userId,
          status: 'accepted',
          family: { status: 'active' },
        },
        select: { id: true, familyId: true },
        orderBy: { id: 'asc' },
      });
      // recipient -> the family and member row they know this user by
      const recipients = new Map<
        string,
        { familyId: string | null; memberId: string | null }
      >();
      for (const membership of memberships) {
        const managerIds = await findCareManagerUserIds(
          tx,
          membership.familyId,
          { memberId: membership.id, userId: check.userId },
        );
        for (const managerId of managerIds) {
          if (!recipients.has(managerId)) {
            recipients.set(managerId, {
              familyId: membership.familyId,
              memberId: membership.id,
            });
          }
        }
      }
      if (recipients.size === 0) {
        recipients.set(check.userId, { familyId: null, memberId: null });
      }

      const profiles = await tx.profile.findMany({
        where: { id: { in: [...recipients.keys()] } },
        select: {
          id: true,
          UserSetting: notificationSettings,
          Device: {
            where: { isActive: true, fcmToken: { not: null } },
            select: { id: true },
          },
        },
      });
      const name = check.user.fullName ?? 'thành viên gia đình';
      const balance = new Intl.NumberFormat('vi-VN').format(
        check.balanceVnd ?? 0,
      );
      const created = [];
      for (const profile of profiles) {
        const self = profile.id === check.userId;
        const whose = self ? 'của bạn' : `của ${name}`;
        const sim = self
          ? 'your SIM'
          : `the SIM for ${check.user.fullName ?? 'a family member'}`;
        const target = recipients.get(profile.id);
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: profile.id,
              related_table: NOTIFICATION_SOURCE_SIM_BALANCE_CHECK,
              related_id: check.id,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const low = check.status === 'low';
        const notification = await tx.notification.create({
          data: {
            family_id: target?.familyId ?? null,
            recipient_user_id: profile.id,
            sender_user_id: self ? null : check.userId,
            notification_type: 'sim_balance_low',
            ...recipientText(profile.UserSetting?.language, {
              title: low ? 'Số dư SIM thấp' : 'Không kiểm tra được số dư SIM',
              message: low
                ? `Số dư SIM ${whose} còn ${balance} đ. Hãy nạp thêm để SMS và cuộc gọi khẩn cấp vẫn gửi được.`
                : `Không kiểm tra được số dư SIM ${whose} 2 buổi sáng liền. Hãy kiểm tra giúp.`,
              english: {
                title: low ? 'Low SIM balance' : 'SIM balance unavailable',
                message: low
                  ? `Only ${(check.balanceVnd ?? 0).toLocaleString('en-US')} VND left on ${sim}. Top up to keep emergency texts and calls working.`
                  : `SafeNet could not check the balance on ${sim} for two mornings in a row. Please check it.`,
              },
            }),
            related_table: NOTIFICATION_SOURCE_SIM_BALANCE_CHECK,
            related_id: check.id,
            metadata: {
              ...(target?.memberId ? { memberId: target.memberId } : {}),
              balanceStatus: check.status,
              ...(low ? { balanceVnd: check.balanceVnd } : {}),
              ...(check.checkedAt
                ? { occurredAt: check.checkedAt.toISOString() }
                : {}),
              detail: {
                version: 1,
                memberUserId: check.userId,
                memberName: name,
                checkedAt: check.checkedAt?.toISOString() ?? null,
                deviceName: check.device?.deviceName,
                simSlot: check.simSlot,
                carrierName: check.carrierName,
                ussdCode: check.ussdCode,
                thresholdVnd: SIM_BALANCE_LOW_THRESHOLD_VND,
              },
            },
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          profile.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && profile.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: profile.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({ notification, recipientUserId: profile.id });
      }
      return created;
    });
  }

  /** Members turning or just turned 18 who were not notified yet. */
  listAgeMilestoneCandidates(now: Date, limit: number) {
    return listAgeMilestoneCandidates(this.prisma, now, limit);
  }

  /** Care managers of [memberId], who turns 18 soon. */
  createFromMemberTurningAdult(memberId: string, now: Date) {
    return this.serializable((tx) =>
      createMemberTurningAdultNotifications(tx, memberId, now),
    );
  }

  /** [userId] has just turned 18. */
  createFromProfileTurnedAdult(userId: string, now: Date) {
    return this.serializable((tx) =>
      createProfileTurnedAdultNotification(tx, userId, now),
    );
  }

  /** Care managers asked to approve a date-of-birth change. */
  createFromDobChangeRequest(requestId: string, now: Date) {
    return this.serializable((tx) =>
      createDobChangeRequestedNotifications(tx, requestId, now),
    );
  }

  /** Managers of a cared-for user whose account moved to another device. */
  createFromDeviceChange(sessionId: string, now: Date) {
    return this.serializable((tx) =>
      createDeviceChangedNotifications(tx, sessionId, now),
    );
  }

  /** The requester hears how their date-of-birth change was decided. */
  createFromDobChangeDecision(requestId: string) {
    return this.serializable((tx) =>
      createDobChangeDecidedNotifications(tx, requestId),
    );
  }

  async createFromReminderLog(logId: string, resendId?: string) {
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:reminder:${logId}`}, 0))`,
      );
      let resendSender: string | undefined;
      if (resendId) {
        const request = await tx.reminderResend.findUnique({
          where: { id: resendId },
        });
        if (!request || request.logId !== logId) return [];
        resendSender = request.requestedByUserId;
      }
      const source = resendId
        ? 'reminder_resend'
        : NOTIFICATION_SOURCE_REMINDER_LOG;
      const sourceId = resendId ?? logId;
      const log = await tx.reminderLog.findUnique({
        where: { id: logId },
        select: {
          id: true,
          status: true,
          memberId: true,
          scheduledAt: true,
          reminder: {
            select: {
              id: true,
              cancelledThrough: true,
              familyId: true,
              creatorUserId: true,
              title: true,
              family: { select: { status: true } },
              targets: { select: { memberId: true } },
            },
          },
          member: {
            select: {
              familyId: true,
              status: true,
              userId: true,
              profile: {
                select: {
                  UserSetting: notificationSettings,
                  Device: {
                    where: { isActive: true, fcmToken: { not: null } },
                    select: { id: true },
                  },
                },
              },
            },
          },
        },
      });
      if (
        !log ||
        (log.reminder.cancelledThrough &&
          log.scheduledAt <= log.reminder.cancelledThrough) ||
        log.scheduledAt.getTime() + REMINDER_CONFIRM_WINDOW_MS <= Date.now() ||
        log.status !== 'due' ||
        log.member.status !== 'accepted' ||
        log.member.familyId !== log.reminder.familyId ||
        log.reminder.family.status !== 'active' ||
        !log.reminder.targets.some((target) => target.memberId === log.memberId)
      ) {
        return [];
      }
      const recipientUserId = log.member.userId;
      const existing = await tx.notification.findUnique({
        where: {
          recipient_user_id_related_table_related_id: {
            recipient_user_id: recipientUserId,
            related_table: source,
            related_id: sourceId,
          },
        },
        select: { id: true },
      });
      if (existing) return [];
      const notification = await tx.notification.create({
        data: {
          family_id: log.reminder.familyId,
          recipient_user_id: recipientUserId,
          sender_user_id: resendSender ?? log.reminder.creatorUserId,
          notification_type: 'reminder',
          title:
            log.member.profile.UserSetting?.language === 'en'
              ? 'Reminder'
              : 'Đến giờ nhắc nhở',
          message: log.reminder.title,
          related_table: source,
          related_id: sourceId,
          metadata: {
            reminderId: log.reminder.id,
            reminderLogId: log.id,
            occurredAt: log.scheduledAt.toISOString(),
          },
        },
        select: safeNotificationSelect,
      });
      const pushEnabled =
        log.member.profile.UserSetting?.pushNotificationsEnabled !== false;
      if (pushEnabled && log.member.profile.Device.length > 0) {
        await tx.notificationDelivery.createMany({
          data: log.member.profile.Device.map((device) => ({
            notificationId: notification.id,
            deviceId: device.id,
          })),
          skipDuplicates: true,
        });
      }
      return [{ notification, recipientUserId }];
    });
  }

  async createFromReminderResend(id: string) {
    const request = await this.prisma.reminderResend.findUnique({
      where: { id },
      select: { logId: true },
    });
    return request ? this.createFromReminderLog(request.logId, id) : [];
  }

  async createFromMessage(messageId: string) {
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:message:${messageId}`}, 0))`,
      );
      const message = await tx.message.findFirst({
        where: {
          id: messageId,
          type: { in: ['text', 'image', 'audio', 'call', 'location'] },
          // Unsent before its push was queued: nothing to announce.
          deletedAt: null,
          conversation: {
            family: { status: 'active' },
          },
        },
        select: {
          id: true,
          conversationId: true,
          senderUserId: true,
          type: true,
          content: true,
          createdAt: true,
          sender: { select: { fullName: true } },
          callLog: { select: { status: true } },
          conversation: {
            select: {
              familyId: true,
              type: true,
              title: true,
              family: { select: { status: true } },
            },
          },
        },
      });
      if (!message) return [];
      if (message.type === 'call' && message.callLog?.status !== 'missed') {
        return [];
      }
      const senderCurrent = await tx.conversationMember.findFirst({
        where: {
          conversationId: message.conversationId,
          userId: message.senderUserId,
          isActive: true,
          profile: {
            family_members_family_members_user_idToprofiles: {
              some: {
                familyId: message.conversation.familyId,
                status: 'accepted',
              },
            },
          },
        },
        select: { id: true },
      });
      if (!senderCurrent) return [];

      const recipients = await tx.conversationMember.findMany({
        where: {
          conversationId: message.conversationId,
          isActive: true,
          userId: { not: message.senderUserId },
          joinedAt: { lte: message.createdAt },
          OR: [{ mutedUntil: null }, { mutedUntil: { lte: new Date() } }],
          profile: {
            family_members_family_members_user_idToprofiles: {
              some: {
                familyId: message.conversation.familyId,
                status: 'accepted',
                family: { status: 'active' },
              },
            },
          },
        },
        distinct: ['userId'],
        select: {
          userId: true,
          profile: {
            select: {
              UserSetting: {
                select: {
                  ...notificationSettings.select,
                  mutedPushCategories: true,
                },
              },
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
            },
          },
        },
      });
      const created = [];
      for (const recipient of recipients) {
        const existing = await tx.notification.findUnique({
          where: {
            recipient_user_id_related_table_related_id: {
              recipient_user_id: recipient.userId,
              related_table: NOTIFICATION_SOURCE_MESSAGE,
              related_id: message.id,
            },
          },
          select: { id: true },
        });
        if (existing) continue;
        const english = recipient.profile.UserSetting?.language === 'en';
        const displayName =
          message.sender.fullName ??
          (english ? 'A family member' : 'Một thành viên gia đình');
        const isMissedCall = message.type === 'call';
        const isGroup =
          message.conversation.type === 'group' &&
          Boolean(message.conversation.title?.trim());
        const pushTitle = isMissedCall
          ? english
            ? 'Missed call'
            : 'Cuộc gọi nhỡ'
          : isGroup
            ? `${displayName} · ${message.conversation.title!.trim()}`
            : displayName;
        let pushBody: string;
        if (isMissedCall) {
          pushBody = english
            ? `Missed call from ${displayName}`
            : `Cuộc gọi nhỡ từ ${displayName}`;
        } else if (message.type === 'image') {
          pushBody = english ? '📷 Photo' : '📷 Ảnh';
        } else if (message.type === 'audio') {
          pushBody = english ? '🎤 Voice message' : '🎤 Tin nhắn thoại';
        } else {
          const raw = (message.content ?? '').trim();
          pushBody =
            raw.length > 100
              ? raw.slice(0, 100)
              : raw ||
                (english
                  ? `New message from ${displayName}`
                  : `Tin nhắn mới từ ${displayName}`);
        }
        const notification = await tx.notification.create({
          data: {
            family_id: message.conversation.familyId,
            recipient_user_id: recipient.userId,
            sender_user_id: message.senderUserId,
            notification_type: 'message',
            title: pushTitle,
            message: pushBody,
            related_table: NOTIFICATION_SOURCE_MESSAGE,
            related_id: message.id,
            metadata: {
              conversationId: message.conversationId,
              messageId: message.id,
              occurredAt: message.createdAt.toISOString(),
            },
          },
          select: safeNotificationSelect,
        });
        if (
          recipient.profile.UserSetting?.pushNotificationsEnabled !== false &&
          recipient.profile.Device.length > 0
        ) {
          await tx.notificationDelivery.createMany({
            data: recipient.profile.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        const settings = recipient.profile.UserSetting;
        created.push({
          notification,
          recipientUserId: recipient.userId,
          allowMessageAlert:
            settings?.pushNotificationsEnabled !== false &&
            !settings?.mutedPushCategories?.includes('messages'),
        });
      }
      return created;
    });
  }

  async createFromCall(callId: string) {
    return this.serializable(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:call:${callId}`}, 0))`,
      );
      const call = await tx.callLog.findFirst({
        where: { id: callId, status: 'ringing' },
        select: {
          id: true,
          familyId: true,
          conversationId: true,
          callerUserId: true,
          calleeUserId: true,
          callType: true,
          createdAt: true,
          expiresAt: true,
          caller: { select: { fullName: true } },
          callee: {
            select: {
              UserSetting: notificationSettings,
              Device: {
                where: { isActive: true, fcmToken: { not: null } },
                select: { id: true },
              },
            },
          },
        },
      });
      if (!call) return [];
      const authorized = await tx.conversation.findFirst({
        where: {
          id: call.conversationId,
          familyId: call.familyId,
          type: 'direct',
          family: { status: 'active' },
          AND: [
            {
              members: {
                some: {
                  userId: call.callerUserId,
                  isActive: true,
                  profile: {
                    family_members_family_members_user_idToprofiles: {
                      some: { familyId: call.familyId, status: 'accepted' },
                    },
                  },
                },
              },
            },
            {
              members: {
                some: {
                  userId: call.calleeUserId,
                  isActive: true,
                  profile: {
                    family_members_family_members_user_idToprofiles: {
                      some: { familyId: call.familyId, status: 'accepted' },
                    },
                  },
                },
              },
            },
          ],
        },
        select: { id: true },
      });
      if (!authorized) return [];
      const existing = await tx.notification.findUnique({
        where: {
          recipient_user_id_related_table_related_id: {
            recipient_user_id: call.calleeUserId,
            related_table: NOTIFICATION_SOURCE_CALL,
            related_id: call.id,
          },
        },
        select: { id: true },
      });
      if (existing) return [];
      const english = call.callee.UserSetting?.language === 'en';
      const displayName =
        call.caller.fullName ??
        (english ? 'A family member' : 'Một thành viên gia đình');
      const notification = await tx.notification.create({
        data: {
          family_id: call.familyId,
          recipient_user_id: call.calleeUserId,
          sender_user_id: call.callerUserId,
          notification_type: 'call_incoming',
          title: english
            ? call.callType === 'video'
              ? 'Incoming video call'
              : 'Incoming voice call'
            : call.callType === 'video'
              ? 'Cuộc gọi video đến'
              : 'Cuộc gọi thoại đến',
          message: english
            ? `${displayName} is calling`
            : `${displayName} đang gọi`,
          related_table: NOTIFICATION_SOURCE_CALL,
          related_id: call.id,
          metadata: {
            callId: call.id,
            conversationId: call.conversationId,
            callType: call.callType,
            callerName: displayName,
            expiresAt: call.expiresAt.toISOString(),
            occurredAt: call.createdAt.toISOString(),
          },
        },
        select: safeNotificationSelect,
      });
      if (
        call.callee.UserSetting?.pushNotificationsEnabled !== false &&
        call.callee.Device.length > 0
      ) {
        await tx.notificationDelivery.createMany({
          data: call.callee.Device.map((device) => ({
            notificationId: notification.id,
            deviceId: device.id,
          })),
          skipDuplicates: true,
        });
      }
      return [{ notification, recipientUserId: call.calleeUserId }];
    });
  }

  async createFamilyNotifications(input: {
    familyId: string;
    senderUserId: string | null;
    recipientUserIds: string[];
    type: NotificationType;
    title: string;
    message: string;
    english?: { title: string; message: string };
    metadata?: Record<string, unknown>;
    metadataByRecipient?: Record<string, Record<string, unknown>>;
    /**
     * Name of a [metadata] id: whoever already has a [type] notification
     * with the same id gets no second one, so a failed send can be retried.
     */
    onceBy?: string;
  }) {
    const uniqueRecipientIds = [...new Set(input.recipientUserIds)].filter(
      Boolean,
    );
    if (uniqueRecipientIds.length === 0) return [];
    const onceId = input.onceBy
      ? (input.metadata?.[input.onceBy] as string | undefined)
      : undefined;

    return this.prisma.$transaction(async (tx) => {
      const told = new Set<string>();
      if (input.onceBy && onceId) {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`notification:${input.type}:${onceId}`}, 0))`,
        );
        const existing = await tx.notification.findMany({
          where: {
            recipient_user_id: { in: uniqueRecipientIds },
            notification_type: input.type,
            metadata: { path: [input.onceBy], equals: onceId },
          },
          select: { recipient_user_id: true },
        });
        for (const row of existing) told.add(row.recipient_user_id);
      }
      const profiles = await tx.profile.findMany({
        where: { id: { in: uniqueRecipientIds.filter((id) => !told.has(id)) } },
        select: {
          id: true,
          UserSetting: notificationSettings,
          Device: {
            where: { isActive: true, fcmToken: { not: null } },
            select: { id: true },
          },
        },
      });
      const created: Array<{
        notification: Prisma.NotificationGetPayload<{
          select: typeof safeNotificationSelect;
        }>;
        recipientUserId: string;
      }> = [];

      for (const recipient of profiles) {
        const notification = await tx.notification.create({
          data: {
            family_id: input.familyId,
            recipient_user_id: recipient.id,
            sender_user_id: input.senderUserId,
            notification_type: input.type,
            ...recipientText(recipient.UserSetting?.language, input),
            related_table: null,
            related_id: null,
            metadata: {
              ...(input.metadata ?? {}),
              ...(input.metadataByRecipient?.[recipient.id] ?? {}),
            } as Prisma.InputJsonValue,
          },
          select: safeNotificationSelect,
        });
        const pushEnabled =
          recipient.UserSetting?.pushNotificationsEnabled !== false;
        if (pushEnabled && recipient.Device.length > 0) {
          await tx.notificationDelivery.createMany({
            data: recipient.Device.map((device) => ({
              notificationId: notification.id,
              deviceId: device.id,
            })),
            skipDuplicates: true,
          });
        }
        created.push({ notification, recipientUserId: recipient.id });
      }
      return created;
    });
  }

  listOwned(
    userId: string,
    query: NotificationListQueryDto,
    cursor?: NotificationCursor,
  ) {
    return this.prisma.notification.findMany({
      where: {
        recipient_user_id: userId,
        AND: [
          HIDE_NON_CENTER_TYPES,
          ...(query.type ? [{ notification_type: { in: query.type } }] : []),
        ],
        ...(query.read === 'read'
          ? { is_read: true }
          : query.read === 'unread'
            ? { is_read: false }
            : {}),
        ...(cursor
          ? {
              OR: [
                { created_at: { lt: cursor.createdAt } },
                { created_at: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: safeNotificationSelect,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  findOwned(userId: string, notificationId: string) {
    return this.prisma.notification.findFirst({
      where: { id: notificationId, recipient_user_id: userId },
      select: safeNotificationSelect,
    });
  }

  unreadCount(userId: string) {
    return this.prisma.notification.count({
      where: {
        recipient_user_id: userId,
        is_read: false,
        ...HIDE_NON_CENTER_TYPES,
      },
    });
  }

  markAllRead(userId: string) {
    const now = new Date();
    return this.prisma.notification.updateMany({
      where: {
        recipient_user_id: userId,
        is_read: false,
        ...HIDE_NON_CENTER_TYPES,
      },
      data: { is_read: true, read_at: now },
    });
  }

  /**
   * The recipient's phone got the push. Only the first report counts, so the
   * stored time measures delivery, not later app opens.
   */
  async markReceived(userId: string, notificationId: string) {
    await this.prisma.notification.updateMany({
      where: {
        id: notificationId,
        recipient_user_id: userId,
        received_at: null,
      },
      data: { received_at: new Date() },
    });
    return this.prisma.notification.findFirst({
      where: { id: notificationId, recipient_user_id: userId },
      select: { id: true, received_at: true },
    });
  }

  markRead(userId: string, notificationId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.notification.findFirst({
        where: { id: notificationId, recipient_user_id: userId },
        select: safeNotificationSelect,
      });
      if (!existing || existing.is_read) return existing;
      return tx.notification.update({
        where: { id: notificationId },
        data: { is_read: true, read_at: new Date() },
        select: safeNotificationSelect,
      });
    });
  }

  /** The deliveries of a new notification not tried yet. */
  async claimInitialDeliveries(notificationId: string, leaseToken: string) {
    const now = new Date();
    const until = new Date(now.getTime() + 120_000);
    await this.prisma.$executeRaw`
      UPDATE public.notification_deliveries SET lease_token = ${leaseToken}::uuid, lease_until = ${until}, updated_at = ${now}
      WHERE notification_id = ${notificationId}::uuid AND status = 'pending' AND attempt_count = 0
        AND (lease_until IS NULL OR lease_until <= ${now})
    `;
    return this.prisma.notificationDelivery.findMany({
      where: {
        notificationId,
        status: 'pending',
        leaseToken,
        leaseUntil: { gt: now },
      },
      select: pendingDeliverySelect,
    });
  }

  findRetryDelivery(deliveryId: string, leaseToken: string) {
    return this.prisma.notificationDelivery.findFirst({
      where: {
        id: deliveryId,
        status: 'pending',
        leaseToken,
        leaseUntil: { gt: new Date() },
      },
      select: retryDeliverySelect,
    });
  }

  claimDueDeliveries(
    now: Date,
    limit: number,
    leaseToken: string,
    lane?: DeliveryLane,
  ) {
    return claimDueDeliveries(this.prisma, now, limit, leaseToken, lane);
  }

  async renewDeliveryLease(id: string, leaseToken: string) {
    const now = new Date();
    const result = await this.prisma.notificationDelivery.updateMany({
      where: { id, status: 'pending', leaseToken, leaseUntil: { gt: now } },
      data: { leaseUntil: new Date(now.getTime() + 120_000) },
    });
    return result.count === 1;
  }

  deliveryStaleReason(notification: RetryNotification, now: Date) {
    return staleReason(this.prisma, notification, now);
  }

  /**
   * Records one FCM attempt. A `pending` result waits until [nextAttemptAt]
   * for the retry sweep.
   */
  recordDeliveryAttempt(
    deliveryId: string,
    result: {
      status: 'pending' | 'sent' | 'failed';
      errorCategory?: string;
      nextAttemptAt?: Date | null;
    },
    leaseToken: string,
    retainLease = false,
  ) {
    const now = new Date();
    return this.prisma.notificationDelivery.updateMany({
      where: {
        id: deliveryId,
        status: 'pending',
        leaseToken,
        leaseUntil: { gt: now },
      },
      data: {
        ...(retainLease ? {} : { leaseToken: null, leaseUntil: null }),
        status: result.status,
        attemptCount: { increment: 1 },
        lastAttemptAt: now,
        sentAt: result.status === 'sent' ? now : null,
        errorCategory: result.status === 'sent' ? null : result.errorCategory,
        nextAttemptAt:
          result.status === 'pending' ? (result.nextAttemptAt ?? now) : null,
        updatedAt: now,
      },
    });
  }

  /** Gives up on a push that is no longer useful, without sending it. */
  markDeliveryStale(deliveryId: string, reason: string, leaseToken: string) {
    return this.prisma.notificationDelivery.updateMany({
      where: {
        id: deliveryId,
        status: 'pending',
        leaseToken,
        leaseUntil: { gt: new Date() },
      },
      data: {
        status: 'failed',
        errorCategory: `stale_${reason}`,
        nextAttemptAt: null,
        updatedAt: new Date(),
      },
    });
  }

  clearInvalidToken(deviceId: string, token: string) {
    return this.prisma.device.updateMany({
      where: { id: deviceId, fcmToken: token },
      data: { fcmToken: null, updatedAt: new Date() },
    });
  }

  listActivePushDevices(userId: string) {
    return this.prisma.device.findMany({
      where: { userId, isActive: true, fcmToken: { not: null } },
      select: { id: true, fcmToken: true },
    });
  }
}
