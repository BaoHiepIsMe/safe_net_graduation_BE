import { randomUUID } from 'node:crypto';
import { safeNotificationDetail } from './notification-detail';
import type { CreatedNotifications } from './source-notifications';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../common/constants/error-codes';
import { NotFoundError, ValidationError } from '../../common/errors/app.error';
import { FirebaseService } from '../../infrastructure/firebase/firebase.service';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import {
  NotificationCursor,
  NotificationListQueryDto,
} from './dto/notification.dto';
import {
  type CallEndedReason,
  NOTIFICATION_CREATED_EVENT,
} from './notifications.constants';
import { NotificationsRepository } from './notifications.repository';
import { type DeliveryLane, nextAttemptAt } from './delivery-retry';
import { isPushMuted } from './push-categories';
import { pushIdsOf, pushStyleOf } from './push-style';

const cursorSchema = z
  .tuple([z.iso.datetime({ offset: true }), z.string().uuid()])
  .transform(([createdAt, id]) => ({ createdAt: new Date(createdAt), id }));

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly repository: NotificationsRepository,
    private readonly firebase: FirebaseService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async processGeofenceEvent(eventId: string) {
    const created = await this.repository.createFromGeofenceEvent(eventId);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  async processSignalLoss(
    input: Parameters<NotificationsRepository['createFromSignalLoss']>[0],
  ) {
    const created = await this.repository.createFromSignalLoss(input);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  async processSosEvent(
    eventId: string,
    afterNotificationCommit?: (
      created: ReadonlyArray<{ recipientUserId: string }>,
    ) => void,
  ) {
    const created = await this.repository.createFromSosEvent(eventId);
    this.emitCreated(created);
    afterNotificationCommit?.(created);
    await this.deliverCreated(created);
    return created;
  }

  /** SOS SMS that the victim's phone could not send to a SafeNet user. */
  async processSosDispatchFailures(dispatchIds: string[]) {
    const created =
      await this.repository.createFromSosDispatchFailures(dispatchIds);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  /** A low or unreadable SIM balance, for the user's care managers. */
  async processSimBalanceCheck(checkId: string) {
    const created = await this.repository.createFromSimBalanceCheck(checkId);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  /**
   * Due 18th-birthday notices: care managers 30 days ahead, the member on
   * the day. One failure never stops the others.
   */
  async processAgeMilestones(now = new Date(), limit = 100) {
    const candidates = await this.repository.listAgeMilestoneCandidates(
      now,
      limit,
    );
    const jobs = [
      ...candidates.turningMemberIds.map(
        (id) => () => this.repository.createFromMemberTurningAdult(id, now),
      ),
      ...candidates.turnedUserIds.map(
        (id) => () => this.repository.createFromProfileTurnedAdult(id, now),
      ),
    ];
    let sent = 0;
    for (const job of jobs) {
      try {
        const created = await job();
        this.emitCreated(created);
        await this.deliverCreated(created);
        sent += created.length;
      } catch {
        this.logger.warn('Age milestone notification failed');
      }
    }
    return sent;
  }

  /** A date-of-birth change waiting for the requester's care managers. */
  async processDobChangeRequest(requestId: string, now = new Date()) {
    const created = await this.repository.createFromDobChangeRequest(
      requestId,
      now,
    );
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  /** A cared-for user signed in on another device, for their managers. */
  async processDeviceChanged(sessionId: string, now = new Date()) {
    const created = await this.repository.createFromDeviceChange(
      sessionId,
      now,
    );
    await this.publishCommitted(created);
    return created;
  }

  /** The decision on a date-of-birth change, for the requester. */
  async processDobChangeDecision(requestId: string) {
    const created =
      await this.repository.createFromDobChangeDecision(requestId);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  /** A fall no SOS announced: none reached the server, or one was open. */
  async processFallEvent(fallEventId: string) {
    const created = await this.repository.createFromFallEvent(fallEventId);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  async processReminderResend(id: string) {
    const created = await this.repository.createFromReminderResend(id);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  async processReminderLog(logId: string) {
    const created = await this.repository.createFromReminderLog(logId);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  /** Push only: no `notification.created`, messages have their own badge. */
  async processMessage(messageId: string) {
    const created = await this.repository.createFromMessage(messageId);
    // A local development server can have realtime chat but no Firebase.
    // Send once per recipient, never once per device or delivery retry.
    if (this.firebase.available === false) {
      for (const item of created) {
        if (!item.allowMessageAlert) continue;
        const n = item.notification;
        const ids = pushIdsOf('message', n.id, n.metadata);
        if (!ids.conversationId) continue;
        try {
          this.realtime.emitToUser(item.recipientUserId, 'message.alert', {
            ...ids,
            notificationId: n.id,
            type: 'message',
            channel_id: 'messages',
            title: n.title,
            body: n.message,
          });
        } catch {
          this.logger.warn('Realtime message alert unavailable');
        }
      }
    }
    await this.deliverCreated(created);
    return created;
  }

  /** Push only: call_incoming is hidden from the notification center. */
  async processCall(callId: string) {
    const created = await this.repository.createFromCall(callId);
    await this.deliverCreated(created);
    return created;
  }

  /** Silent data-only push so callee's CallKit ringing UI dismisses immediately. */
  async notifyCallEnded(
    calleeUserId: string,
    callId: string,
    reason: CallEndedReason,
  ) {
    let devices;
    try {
      devices = await this.repository.listActivePushDevices(calleeUserId);
    } catch {
      this.logger.warn('Active device lookup failed for call_ended push');
      return;
    }
    await Promise.all(
      devices.map(async (device) => {
        if (!device.fcmToken) return;
        const result = await this.firebase.sendDataMessage({
          token: device.fcmToken,
          data: { type: 'call_ended', callId, reason },
          androidPriority: 'high',
          ttlMs: 30_000,
        });
        if (result.invalidToken) {
          try {
            await this.repository.clearInvalidToken(device.id, device.fcmToken);
          } catch {
            this.logger.warn('Invalid FCM token cleanup failed');
          }
        }
      }),
    );
  }

  async publishCommitted(created: CreatedNotifications) {
    this.emitCreated(created);
    await this.deliverCreated(created);
  }

  async notifyFamilyEvent(
    input: Parameters<NotificationsRepository['createFamilyNotifications']>[0],
  ) {
    const created = await this.repository.createFamilyNotifications(input);
    this.emitCreated(created);
    await this.deliverCreated(created);
    return created;
  }

  private emitCreated(
    created: Array<{
      notification: Record<string, any>;
      recipientUserId: string;
    }>,
  ) {
    for (const item of created) {
      try {
        this.realtime.emitToUser(
          item.recipientUserId,
          NOTIFICATION_CREATED_EVENT,
          this.mapNotification(item.notification),
        );
      } catch {
        this.logger.warn('Realtime notification delivery failed');
      }
    }
  }

  private async deliverCreated(
    created: Array<{ notification: { id: string } }>,
  ) {
    for (const item of created) {
      await this.deliverNotification(item.notification.id);
    }
  }

  async list(userId: string, query: NotificationListQueryDto) {
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const rows = await this.repository.listOwned(userId, query, cursor);
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const last = pageRows.at(-1);
    return {
      data: pageRows.map((row) => this.mapNotification(row)),
      pagination: {
        limit: query.limit,
        nextCursor: hasMore && last ? this.encodeCursor(last) : null,
        hasMore,
      },
    };
  }

  async getOne(userId: string, notificationId: string) {
    const row = await this.repository.findOwned(userId, notificationId);
    if (!row) this.notFound();
    return this.mapNotification(row);
  }

  async unreadCount(userId: string) {
    return { count: await this.repository.unreadCount(userId) };
  }

  async markAllRead(userId: string) {
    const result = await this.repository.markAllRead(userId);
    return { updatedCount: result.count };
  }

  async markReceived(userId: string, notificationId: string) {
    const row = await this.repository.markReceived(userId, notificationId);
    if (!row) this.notFound();
    return { id: row.id, receivedAt: row.received_at };
  }

  async markRead(userId: string, notificationId: string) {
    const row = await this.repository.markRead(userId, notificationId);
    if (!row) this.notFound();
    return this.mapNotification(row);
  }

  private async deliverNotification(notificationId: string) {
    let deliveries;
    const leaseToken = randomUUID();
    try {
      deliveries = await this.repository.claimInitialDeliveries(
        notificationId,
        leaseToken,
      );
    } catch {
      this.logger.warn('Notification delivery lookup failed');
      return;
    }
    for (const delivery of deliveries)
      await this.withDeliveryLease(delivery, leaseToken);
  }

  /**
   * The retry sweep: claims due deliveries and tries each once more, unless
   * the push is no longer useful. Returns how many were claimed.
   */
  async retryDueDeliveries(
    now = new Date(),
    limit = 50,
    lane: DeliveryLane = 'alerts',
  ) {
    const leaseToken = randomUUID();
    const ids = await this.repository.claimDueDeliveries(
      now,
      limit,
      leaseToken,
      lane,
    );
    for (const id of ids) {
      try {
        const delivery = await this.repository.findRetryDelivery(
          id,
          leaseToken,
        );
        if (!delivery) continue;
        const stale = await this.repository.deliveryStaleReason(
          delivery.notification,
          now,
        );
        if (stale) {
          await this.repository.markDeliveryStale(
            delivery.id,
            stale,
            leaseToken,
          );
          continue;
        }
        await this.withDeliveryLease(delivery, leaseToken);
      } catch {
        this.logger.warn('Notification retry failed');
      }
    }
    return ids.length;
  }

  private async withDeliveryLease(
    delivery: Parameters<NotificationsService['attemptDelivery']>[0],
    leaseToken: string,
  ) {
    if (!(await this.repository.renewDeliveryLease(delivery.id, leaseToken)))
      return;
    let renewing = false;
    const heartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void this.repository
        .renewDeliveryLease(delivery.id, leaseToken)
        .catch(() => this.logger.warn('Notification lease renewal failed'))
        .finally(() => {
          renewing = false;
        });
    }, 30_000);
    heartbeat.unref();
    try {
      await this.attemptDelivery(delivery, leaseToken);
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * Sends one delivery, retrying at once after a first transient failure;
   * a later failure waits for the sweep ([nextAttemptAt]).
   */
  private async attemptDelivery(
    delivery: {
      id: string;
      attemptCount: number;
      device: {
        id: string;
        userId: string;
        fcmToken: string | null;
        isActive: boolean;
      };
      notification: {
        recipient_user_id: string;
        id: string;
        title: string;
        message: string;
        notification_type: string;
        metadata: unknown;
        profiles_notifications_recipient_user_idToprofiles: {
          UserSetting: {
            pushNotificationsEnabled: boolean | null;
            mutedPushCategories?: string[];
          } | null;
        };
      };
    },
    leaseToken: string,
  ) {
    const setting =
      delivery.notification.profiles_notifications_recipient_user_idToprofiles
        .UserSetting;
    // All pushes off, or this type's switch off: the notification stays in
    // the app's list, only the push is skipped.
    if (
      setting?.pushNotificationsEnabled === false ||
      isPushMuted(
        delivery.notification.notification_type,
        setting?.mutedPushCategories,
      )
    ) {
      await this.safeRecord(
        delivery.id,
        leaseToken,
        'failed',
        'preference_disabled',
      );
      return;
    }
    const token = delivery.device.fcmToken;
    if (
      delivery.device.userId !== delivery.notification.recipient_user_id ||
      !delivery.device.isActive ||
      !token
    ) {
      await this.safeRecord(
        delivery.id,
        leaseToken,
        'failed',
        'token_unavailable',
      );
      return;
    }
    let attempts = delivery.attemptCount;
    for (;;) {
      const result =
        delivery.notification.notification_type === 'call_incoming'
          ? await this.sendIncomingCallDataPush(token, delivery.notification)
          : await this.sendVisiblePush(token, delivery.notification);
      attempts++;
      if (result.status === 'success') {
        await this.safeRecord(delivery.id, leaseToken, 'sent');
        return;
      }
      if (result.status === 'disabled') {
        await this.safeRecord(
          delivery.id,
          leaseToken,
          'failed',
          'provider_disabled',
        );
        return;
      }
      if (result.invalidToken) {
        await this.safeRecord(
          delivery.id,
          leaseToken,
          'failed',
          'invalid_token',
        );
        try {
          await this.repository.clearInvalidToken(delivery.device.id, token);
        } catch {
          this.logger.warn('Invalid FCM token cleanup failed');
        }
        return;
      }
      const now = new Date();
      const next = result.retryable ? nextAttemptAt(attempts, now) : null;
      const category = result.errorCategory ?? 'permanent';
      if (!next) {
        await this.safeRecord(delivery.id, leaseToken, 'failed', category);
        return;
      }
      const kept = await this.safeRecord(
        delivery.id,
        leaseToken,
        'pending',
        category,
        next,
        next <= now,
      );
      if (!kept || next > now) return;
    }
  }

  private async sendVisiblePush(
    token: string,
    notification: {
      id: string;
      notification_type: string;
      recipient_user_id?: string;
      sender_user_id?: string | null;
      related_id?: string | null;
      title: string;
      message: string;
      metadata: unknown;
    },
  ) {
    const type = notification.notification_type;
    const style = pushStyleOf(type);
    let priority = false;
    const careAlert = style.channelId === 'emergency';
    if (notification.recipient_user_id && careAlert) {
      try {
        priority = await this.repository.canInterruptForCare(
          notification.recipient_user_id,
          type,
          notification.sender_user_id,
          notification.related_id,
        );
      } catch {
        this.logger.warn(
          'Care priority unavailable, delivering standard notification',
        );
      }
    }
    const ids = pushIdsOf(type, notification.id, notification.metadata);
    return this.firebase.sendPushNotification({
      token,
      title: notification.title,
      // A lock screen must not say why an account was restricted.
      body: type === 'account_notice' ? 'SafeNet' : notification.message,
      data: {
        notificationId: notification.id,
        ...(notification.recipient_user_id
          ? { recipientUserId: notification.recipient_user_id }
          : {}),
        type,
        ...ids,
        ...(priority ? { carePriority: '1' } : {}),
      },
      channelId: careAlert && !priority ? 'reminders' : style.channelId,
      urgent: careAlert ? priority : style.urgent,
      dataOnlyOnAndroid: style.dataOnlyOnAndroid,
      // Chat alerts stack per conversation on iOS.
      threadId: ids.conversationId,
      // A retry that reaches the phone twice replaces, never stacks.
      collapseKey: notification.id,
    });
  }

  private sendIncomingCallDataPush(
    token: string,
    notification: { metadata: unknown },
  ) {
    const meta =
      notification.metadata && typeof notification.metadata === 'object'
        ? (notification.metadata as Record<string, unknown>)
        : {};
    const expiresAt = typeof meta.expiresAt === 'string' ? meta.expiresAt : '';
    const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
    const ttlMs = Number.isFinite(expiresAtMs)
      ? Math.max(0, expiresAtMs - Date.now())
      : 45_000;
    return this.firebase.sendDataMessage({
      token,
      data: {
        type: 'call_incoming',
        channel_id: pushStyleOf('call_incoming').channelId,
        callId: typeof meta.callId === 'string' ? meta.callId : '',
        callType: typeof meta.callType === 'string' ? meta.callType : 'voice',
        callerName:
          typeof meta.callerName === 'string'
            ? meta.callerName
            : 'Một thành viên gia đình',
        conversationId:
          typeof meta.conversationId === 'string' ? meta.conversationId : '',
        expiresAt,
      },
      androidPriority: 'high',
      ttlMs,
    });
  }

  private async safeRecord(
    id: string,
    leaseToken: string,
    status: 'pending' | 'sent' | 'failed',
    errorCategory?: string,
    nextAttemptAt?: Date,
    retainLease = false,
  ) {
    try {
      const result = await this.repository.recordDeliveryAttempt(
        id,
        {
          status,
          errorCategory,
          nextAttemptAt,
        },
        leaseToken,
        retainLease,
      );
      return result.count === 1;
    } catch {
      this.logger.warn('Notification delivery audit update failed');
      return false;
    }
  }

  private mapNotification(row: any) {
    return {
      id: row.id,
      familyId: row.family_id,
      type: row.notification_type,
      title: row.title,
      message: row.message,
      metadata: this.mapMetadata(row.metadata),
      isRead: row.is_read,
      readAt: row.read_at,
      createdAt: row.created_at,
    };
  }

  private mapMetadata(value: unknown) {
    const metadata =
      typeof value === 'object' && value !== null
        ? (value as Record<string, unknown>)
        : {};
    return {
      geofenceId:
        typeof metadata.geofenceId === 'string' ? metadata.geofenceId : null,
      geofenceName:
        typeof metadata.geofenceName === 'string'
          ? metadata.geofenceName
          : null,
      memberId:
        typeof metadata.memberId === 'string' ? metadata.memberId : null,
      transition:
        metadata.transition === 'enter' || metadata.transition === 'exit'
          ? metadata.transition
          : null,
      occurredAt:
        typeof metadata.occurredAt === 'string' ? metadata.occurredAt : null,
      sosEventId:
        typeof metadata.sosEventId === 'string' ? metadata.sosEventId : null,
      reminderId:
        typeof metadata.reminderId === 'string' ? metadata.reminderId : null,
      reminderLogId:
        typeof metadata.reminderLogId === 'string'
          ? metadata.reminderLogId
          : null,
      conversationId:
        typeof metadata.conversationId === 'string'
          ? metadata.conversationId
          : null,
      messageId:
        typeof metadata.messageId === 'string' ? metadata.messageId : null,
      callId: typeof metadata.callId === 'string' ? metadata.callId : null,
      callType:
        metadata.callType === 'voice' || metadata.callType === 'video'
          ? metadata.callType
          : null,
      ...(typeof metadata.decision === 'string'
        ? { decision: metadata.decision }
        : {}),
      ...(typeof metadata.action === 'string'
        ? { action: metadata.action }
        : {}),
      ...(typeof metadata.priority === 'string'
        ? { priority: metadata.priority }
        : {}),
      ...(typeof metadata.fallEventId === 'string'
        ? { fallEventId: metadata.fallEventId }
        : {}),
      ...(typeof metadata.pressedAt === 'string'
        ? { pressedAt: metadata.pressedAt }
        : {}),
      ...(typeof metadata.dispatchId === 'string'
        ? { dispatchId: metadata.dispatchId }
        : {}),
      ...(typeof metadata.balanceVnd === 'number'
        ? { balanceVnd: metadata.balanceVnd }
        : {}),
      ...(typeof metadata.balanceStatus === 'string'
        ? { balanceStatus: metadata.balanceStatus }
        : {}),
      ...(safeNotificationDetail(metadata.detail)
        ? { detail: safeNotificationDetail(metadata.detail) }
        : {}),
      // These identifiers/snapshots are already stored by event producers.
      // Keep an explicit whitelist; never expose arbitrary event metadata.
      ...Object.fromEntries(
        [
          'requestId',
          'invitationId',
          'cameraId',
          'linkId',
          'news',
          'birthday',
          'reason',
          'lastLocationAt',
          'lastSeenAt',
          'ticketRef',
          'link',
        ]
          .filter((key) => typeof metadata[key] === 'string')
          .map((key) => [key, metadata[key]]),
      ),
      ...Object.fromEntries(
        ['latitude', 'longitude']
          .filter(
            (key) =>
              typeof metadata[key] === 'number' &&
              Number.isFinite(metadata[key]),
          )
          .map((key) => [key, metadata[key]]),
      ),
    };
  }

  private encodeCursor(row: { id: string; created_at: Date }) {
    return Buffer.from(
      `${row.created_at.toISOString()}|${row.id}`,
      'utf8',
    ).toString('base64url');
  }

  private decodeCursor(cursor: string): NotificationCursor {
    try {
      const parsed = cursorSchema.safeParse(
        Buffer.from(cursor, 'base64url').toString('utf8').split('|'),
      );
      if (!parsed.success) throw new Error('invalid cursor');
      return parsed.data;
    } catch {
      throw new ValidationError(
        [{ path: ['cursor'], message: 'Invalid notification cursor' }],
        'Invalid cursor',
      );
    }
  }

  private notFound(): never {
    throw new NotFoundError(
      'Notification not found',
      ErrorCode.NOTIFICATION_NOT_FOUND,
    );
  }
}
