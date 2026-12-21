import { NotFoundError, ValidationError } from '../../common/errors/app.error';
import { FirebaseService } from '../../infrastructure/firebase/firebase.service';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const NOTIFICATION_ID = '33333333-3333-4333-8333-333333333333';
const DEVICE_ID = '44444444-4444-4444-8444-444444444444';
const DELIVERY_ID = '55555555-5555-4555-8555-555555555555';
const now = new Date('2026-08-27T00:00:00.000Z');
const row = {
  id: NOTIFICATION_ID,
  family_id: null,
  notification_type: 'geofence_enter',
  title: 'Safe-zone enter',
  message: 'Member entered Home',
  metadata: { geofenceId: crypto.randomUUID() },
  is_read: false,
  read_at: null,
  created_at: now,
};

describe('NotificationsService', () => {
  function setup() {
    const repository = {
      createFromGeofenceEvent: jest.fn().mockResolvedValue([]),
      createFromSosEvent: jest.fn().mockResolvedValue([]),
      createFromReminderLog: jest.fn().mockResolvedValue([]),
      createFromMessage: jest.fn().mockResolvedValue([]),
      createFromCall: jest.fn().mockResolvedValue([]),
      claimInitialDeliveries: jest.fn().mockResolvedValue([]),
      recordDeliveryAttempt: jest.fn().mockResolvedValue({ count: 1 }),
      renewDeliveryLease: jest.fn().mockResolvedValue(true),
      clearInvalidToken: jest.fn().mockResolvedValue({ count: 1 }),
      listActivePushDevices: jest.fn().mockResolvedValue([]),
      listOwned: jest.fn().mockResolvedValue([]),
      findOwned: jest.fn().mockResolvedValue(row),
      unreadCount: jest.fn().mockResolvedValue(2),
      markAllRead: jest.fn().mockResolvedValue({ count: 2 }),
      markRead: jest
        .fn()
        .mockResolvedValue({ ...row, is_read: true, read_at: now }),
      markReceived: jest
        .fn()
        .mockResolvedValue({ id: NOTIFICATION_ID, received_at: now }),
      createFromSosDispatchFailures: jest.fn().mockResolvedValue([]),
    };
    const firebase = {
      available: true,
      sendPushNotification: jest.fn(),
      sendDataMessage: jest.fn(),
    };
    const realtime = { emitToUser: jest.fn() };
    return {
      repository,
      firebase,
      realtime,
      service: new NotificationsService(
        repository as unknown as NotificationsRepository,
        firebase as unknown as FirebaseService,
        realtime as unknown as RealtimeGateway,
      ),
    };
  }

  const delivery = () => ({
    id: DELIVERY_ID,
    attemptCount: 0,
    device: { id: DEVICE_ID, fcmToken: 'private-token', isActive: true },
    notification: {
      id: NOTIFICATION_ID,
      title: row.title,
      message: row.message,
      notification_type: row.notification_type,
      profiles_notifications_recipient_user_idToprofiles: {
        UserSetting: {
          pushNotificationsEnabled: true as boolean,
          mutedPushCategories: [] as string[],
        },
      },
    },
  });

  it('returns only whitelisted event identifiers and location snapshots', async () => {
    const { repository, service } = setup();
    repository.findOwned.mockResolvedValue({
      ...row,
      metadata: {
        requestId: 'r',
        invitationId: 'i',
        cameraId: 'c',
        linkId: 'l',
        news: 'proposed',
        birthday: '2026-12-30',
        reason: 'no_connection',
        lastLocationAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        latitude: 10.5,
        longitude: 106.5,
        secret: 'do-not-expose',
      },
    });
    const result = await service.getOne(USER_ID, NOTIFICATION_ID);
    expect(result.metadata).toMatchObject({
      requestId: 'r',
      invitationId: 'i',
      cameraId: 'c',
      linkId: 'l',
      latitude: 10.5,
      longitude: 106.5,
    });
    expect(result.metadata).not.toHaveProperty('secret');
  });

  it('emits only after durable creation and only to the private recipient room', async () => {
    const { repository, realtime, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER_ID,
      'notification.created',
      expect.objectContaining({ id: NOTIFICATION_ID }),
    );
    const payload = realtime.emitToUser.mock.calls[0][2];
    expect(payload).not.toHaveProperty('fcmToken');
    expect(payload).not.toHaveProperty('deliveries');
    expect(payload).not.toHaveProperty('errorCategory');
  });

  it('uses the same persisted notification pipeline for SOS alerts', async () => {
    const { repository, realtime, service } = setup();
    repository.createFromSosEvent.mockResolvedValue([
      {
        notification: {
          ...row,
          notification_type: 'sos_alert',
          metadata: {
            sosEventId: crypto.randomUUID(),
            occurredAt: now.toISOString(),
          },
        },
        recipientUserId: USER_ID,
      },
    ]);
    await service.processSosEvent(crypto.randomUUID());
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER_ID,
      'notification.created',
      expect.objectContaining({
        id: NOTIFICATION_ID,
        type: 'sos_alert',
        metadata: expect.objectContaining({ sosEventId: expect.any(String) }),
      }),
    );
  });

  it('runs the SOS post-commit callback before any external FCM attempt', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromSosEvent.mockResolvedValue([
      {
        notification: {
          ...row,
          notification_type: 'sos_alert',
          metadata: { sosEventId: crypto.randomUUID() },
        },
        recipientUserId: USER_ID,
      },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([delivery()]);
    firebase.sendPushNotification.mockResolvedValue({ status: 'success' });
    const afterCommit = jest.fn(() => {
      expect(firebase.sendPushNotification).not.toHaveBeenCalled();
    });
    await service.processSosEvent(crypto.randomUUID(), afterCommit);
    expect(afterCommit).toHaveBeenCalledTimes(1);
    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
  });

  it('uses the persisted notification pipeline for a reminder occurrence', async () => {
    const { repository, realtime, service } = setup();
    repository.createFromReminderLog.mockResolvedValue([
      {
        notification: {
          ...row,
          notification_type: 'reminder',
          metadata: {
            reminderId: crypto.randomUUID(),
            reminderLogId: crypto.randomUUID(),
          },
        },
        recipientUserId: USER_ID,
      },
    ]);
    await service.processReminderLog(crypto.randomUUID());
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER_ID,
      'notification.created',
      expect.objectContaining({ type: 'reminder' }),
    );
  });

  it('does not emit or push when notification persistence creates nothing', async () => {
    const { firebase, realtime, service } = setup();
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(realtime.emitToUser).not.toHaveBeenCalled();
    expect(firebase.sendPushNotification).not.toHaveBeenCalled();
  });

  it('records success and sends no coordinates or secrets in FCM data', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([delivery()]);
    firebase.sendPushNotification.mockResolvedValue({ status: 'success' });
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).toHaveBeenCalledWith({
      token: 'private-token',
      title: row.title,
      body: row.message,
      data: {
        notificationId: NOTIFICATION_ID,
        type: 'geofence_enter',
        id: NOTIFICATION_ID,
      },
      channelId: 'reminders',
      urgent: false,
      dataOnlyOnAndroid: true,
      threadId: undefined,
      collapseKey: NOTIFICATION_ID,
    });
    expect(repository.recordDeliveryAttempt).toHaveBeenCalledWith(
      DELIVERY_ID,
      {
        status: 'sent',
        errorCategory: undefined,
      },
      expect.any(String),
      false,
    );
  });

  it('falls back to a single socket alert for an unmuted recipient without Firebase', async () => {
    const { repository, firebase, realtime, service } = setup();
    firebase.available = false;
    const conversationId = crypto.randomUUID();
    const notification = {
      ...row,
      notification_type: 'message',
      metadata: { conversationId },
    };
    repository.createFromMessage.mockResolvedValue([
      { notification, recipientUserId: USER_ID, allowMessageAlert: true },
      { notification, recipientUserId: 'muted', allowMessageAlert: false },
    ]);
    await service.processMessage(crypto.randomUUID());
    expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER_ID,
      'message.alert',
      expect.objectContaining({
        type: 'message',
        conversationId,
        channel_id: 'messages',
      }),
    );
  });

  it('pushes chat messages with their conversation but keeps them out of the in-app feed', async () => {
    const { repository, firebase, realtime, service } = setup();
    const messageRow = { ...row, notification_type: 'message' };
    repository.createFromMessage.mockResolvedValue([
      { notification: messageRow, recipientUserId: USER_ID },
    ]);
    const conversationId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const d = delivery();
    repository.claimInitialDeliveries.mockResolvedValue([
      {
        ...d,
        notification: {
          ...d.notification,
          notification_type: 'message',
          metadata: { conversationId, messageId },
        },
      },
    ]);
    firebase.sendPushNotification.mockResolvedValue({ status: 'success' });
    await service.processMessage(crypto.randomUUID());
    expect(realtime.emitToUser).not.toHaveBeenCalled();
    expect(firebase.sendPushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          notificationId: NOTIFICATION_ID,
          type: 'message',
          conversationId,
          messageId,
          id: conversationId,
        },
        channelId: 'messages',
        urgent: false,
        dataOnlyOnAndroid: true,
        threadId: conversationId,
      }),
    );
  });

  it('clears only a permanently invalid token and does not retry it', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([delivery()]);
    firebase.sendPushNotification.mockResolvedValue({
      status: 'failure',
      errorCategory: 'invalid_token',
      retryable: false,
      invalidToken: true,
    });
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
    expect(repository.clearInvalidToken).toHaveBeenCalledWith(
      DEVICE_ID,
      'private-token',
    );
  });

  it('retries a transient failure once inline, then leaves it to the sweep', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([delivery()]);
    firebase.sendPushNotification.mockResolvedValue({
      status: 'failure',
      errorCategory: 'transient',
      retryable: true,
      invalidToken: false,
    });
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(2);
    expect(repository.clearInvalidToken).not.toHaveBeenCalled();
    const [, first] = repository.recordDeliveryAttempt.mock.calls[0];
    const [, second] = repository.recordDeliveryAttempt.mock.calls[1];
    expect(first.status).toBe('pending');
    expect(second).toMatchObject({
      status: 'pending',
      errorCategory: 'transient',
    });
    const wait = second.nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(25_000); // 30 s backoff
    expect(wait).toBeLessThanOrEqual(30_000);
  });

  it('gives up after the last attempt', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([
      { ...delivery(), attemptCount: 5 },
    ]);
    firebase.sendPushNotification.mockResolvedValue({
      status: 'failure',
      errorCategory: 'transient',
      retryable: true,
      invalidToken: false,
    });
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
    expect(repository.recordDeliveryAttempt).toHaveBeenLastCalledWith(
      DELIVERY_ID,
      { status: 'failed', errorCategory: 'transient' },
      expect.any(String),
      false,
    );
  });

  it('attempts every eligible device without duplicating the notification', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([
      delivery(),
      {
        ...delivery(),
        id: crypto.randomUUID(),
        device: {
          ...delivery().device,
          id: crypto.randomUUID(),
          fcmToken: 'second-token',
        },
      },
    ]);
    firebase.sendPushNotification.mockResolvedValue({ status: 'success' });
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(repository.createFromGeofenceEvent).toHaveBeenCalledTimes(1);
    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(2);
  });

  it('does not send to inactive devices or devices whose current token is null', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    repository.claimInitialDeliveries.mockResolvedValue([
      { ...delivery(), device: { ...delivery().device, isActive: false } },
      {
        ...delivery(),
        id: crypto.randomUUID(),
        device: { ...delivery().device, fcmToken: null },
      },
    ]);
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).not.toHaveBeenCalled();
    expect(repository.recordDeliveryAttempt).toHaveBeenCalledTimes(2);
  });

  it('rechecks the current push preference before contacting FCM', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    const disabled = delivery();
    disabled.notification.profiles_notifications_recipient_user_idToprofiles.UserSetting.pushNotificationsEnabled = false;
    repository.claimInitialDeliveries.mockResolvedValue([disabled]);
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).not.toHaveBeenCalled();
    expect(repository.recordDeliveryAttempt).toHaveBeenCalledWith(
      DELIVERY_ID,
      {
        status: 'failed',
        errorCategory: 'preference_disabled',
      },
      expect.any(String),
      false,
    );
  });

  it('skips the push of a muted type but sends other types', async () => {
    const { repository, firebase, service } = setup();
    repository.createFromGeofenceEvent.mockResolvedValue([
      { notification: row, recipientUserId: USER_ID },
    ]);
    const muted = delivery();
    muted.notification.profiles_notifications_recipient_user_idToprofiles.UserSetting.mutedPushCategories =
      ['location'];
    repository.claimInitialDeliveries.mockResolvedValue([muted]);
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).not.toHaveBeenCalled();
    expect(repository.recordDeliveryAttempt).toHaveBeenCalledWith(
      DELIVERY_ID,
      {
        status: 'failed',
        errorCategory: 'preference_disabled',
      },
      expect.any(String),
      false,
    );

    const other = delivery();
    other.notification.profiles_notifications_recipient_user_idToprofiles.UserSetting.mutedPushCategories =
      ['messages', 'system'];
    repository.claimInitialDeliveries.mockResolvedValue([other]);
    firebase.sendPushNotification.mockResolvedValue({
      status: 'success',
      successCount: 1,
      failureCount: 0,
    });
    await service.processGeofenceEvent(crypto.randomUUID());
    expect(firebase.sendPushNotification).toHaveBeenCalledTimes(1);
  });

  it('keeps all REST reads and read mutations owner-scoped', async () => {
    const { repository, service } = setup();
    await service.getOne(USER_ID, NOTIFICATION_ID);
    await service.markRead(USER_ID, NOTIFICATION_ID);
    await service.markAllRead(USER_ID);
    await service.unreadCount(USER_ID);
    expect(repository.findOwned).toHaveBeenCalledWith(USER_ID, NOTIFICATION_ID);
    expect(repository.markRead).toHaveBeenCalledWith(USER_ID, NOTIFICATION_ID);
    expect(repository.markAllRead).toHaveBeenCalledWith(USER_ID);
    expect(repository.unreadCount).toHaveBeenCalledWith(USER_ID);
    expect(repository.findOwned).not.toHaveBeenCalledWith(
      OTHER_ID,
      NOTIFICATION_ID,
    );
  });

  it('records the first receipt of an owned notification only', async () => {
    const { repository, service } = setup();
    await expect(
      service.markReceived(USER_ID, NOTIFICATION_ID),
    ).resolves.toEqual({ id: NOTIFICATION_ID, receivedAt: now });
    expect(repository.markReceived).toHaveBeenCalledWith(
      USER_ID,
      NOTIFICATION_ID,
    );
    repository.markReceived.mockResolvedValue(null);
    await expect(
      service.markReceived(OTHER_ID, NOTIFICATION_ID),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('pushes a failed SOS SMS to the member it did not reach', async () => {
    const { repository, realtime, service } = setup();
    repository.createFromSosDispatchFailures.mockResolvedValue([
      {
        notification: { ...row, notification_type: 'sos_sms_failed' },
        recipientUserId: OTHER_ID,
      },
    ]);
    await service.processSosDispatchFailures(['d-1']);
    expect(repository.createFromSosDispatchFailures).toHaveBeenCalledWith([
      'd-1',
    ]);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      OTHER_ID,
      'notification.created',
      expect.objectContaining({ type: 'sos_sms_failed' }),
    );
  });

  it('returns stable not-found and invalid-cursor errors', async () => {
    const { repository, service } = setup();
    repository.findOwned.mockResolvedValue(null);
    await expect(
      service.getOne(USER_ID, NOTIFICATION_ID),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      service.list(USER_ID, { limit: 20, read: 'all', cursor: 'bad' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('sends data-only high-priority push with remaining TTL for call_incoming', async () => {
    const { repository, firebase, realtime, service } = setup();
    const callId = crypto.randomUUID();
    const conversationId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 30_000).toISOString();
    repository.createFromCall.mockResolvedValue([
      {
        notification: { ...row, notification_type: 'call_incoming' },
        recipientUserId: USER_ID,
      },
    ]);
    const d = delivery();
    repository.claimInitialDeliveries.mockResolvedValue([
      {
        ...d,
        notification: {
          ...d.notification,
          notification_type: 'call_incoming',
          metadata: {
            callId,
            callType: 'video',
            callerName: 'Mẹ',
            conversationId,
            expiresAt,
          },
        },
      },
    ]);
    firebase.sendDataMessage.mockResolvedValue({ status: 'success' });

    await service.processCall(callId);

    expect(realtime.emitToUser).not.toHaveBeenCalled();
    expect(firebase.sendPushNotification).not.toHaveBeenCalled();
    expect(firebase.sendDataMessage).toHaveBeenCalledWith({
      token: 'private-token',
      data: {
        type: 'call_incoming',
        channel_id: 'calls',
        callId,
        callType: 'video',
        callerName: 'Mẹ',
        conversationId,
        expiresAt,
      },
      androidPriority: 'high',
      ttlMs: expect.any(Number),
    });
    const ttlMs = firebase.sendDataMessage.mock.calls[0][0].ttlMs as number;
    expect(ttlMs).toBeGreaterThan(20_000);
    expect(ttlMs).toBeLessThanOrEqual(30_000);
  });

  it('sends call_ended data-only push to all active callee devices and clears invalid tokens', async () => {
    const { repository, firebase, service } = setup();
    const callId = crypto.randomUUID();
    const secondDevice = crypto.randomUUID();
    repository.listActivePushDevices.mockResolvedValue([
      { id: DEVICE_ID, fcmToken: 'good-token' },
      { id: secondDevice, fcmToken: 'dead-token' },
    ]);
    firebase.sendDataMessage
      .mockResolvedValueOnce({ status: 'success' })
      .mockResolvedValueOnce({
        status: 'failure',
        errorCategory: 'invalid_token',
        invalidToken: true,
        retryable: false,
      });

    await service.notifyCallEnded(USER_ID, callId, 'accepted');

    expect(firebase.sendDataMessage).toHaveBeenCalledTimes(2);
    expect(firebase.sendDataMessage).toHaveBeenCalledWith({
      token: 'good-token',
      data: { type: 'call_ended', callId, reason: 'accepted' },
      androidPriority: 'high',
      ttlMs: 30_000,
    });
    expect(repository.clearInvalidToken).toHaveBeenCalledWith(
      secondDevice,
      'dead-token',
    );
  });

  it('preserves metadata.requestId for dob_change_requested notifications', async () => {
    const { repository, service } = setup();
    const requestId = crypto.randomUUID();
    const memberId = crypto.randomUUID();
    repository.findOwned.mockResolvedValue({
      ...row,
      notification_type: 'dob_change_requested',
      metadata: { requestId, memberId },
    });

    const result = await service.getOne(USER_ID, NOTIFICATION_ID);

    expect(result.metadata).toMatchObject({ requestId, memberId });
  });
});
