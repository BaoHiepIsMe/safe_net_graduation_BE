import { ConfigService } from '@nestjs/config';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import {
  buildPushMessage,
  classifyFcmError,
  FirebaseService,
} from './firebase.service';

jest.mock('firebase-admin/app', () => ({
  getApps: jest.fn(() => []),
  initializeApp: jest.fn(() => ({ name: 'test-app' })),
  cert: jest.fn((c) => c),
}));

const sendMock = jest.fn();
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: sendMock })),
}));

describe('FirebaseService disabled behavior', () => {
  it('never reports a fake successful delivery when FCM is disabled', async () => {
    const service = new FirebaseService({
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService);
    service.onModuleInit();

    await expect(
      service.sendPushNotification({
        token: 'sensitive-token',
        title: 'Private title',
        body: 'Private body',
      }),
    ).resolves.toEqual({ status: 'disabled' });

    await expect(
      service.sendDataMessage({
        token: 'sensitive-token',
        data: { type: 'call_incoming', callId: 'c1' },
      }),
    ).resolves.toEqual({ status: 'disabled' });

    await expect(
      service.sendMulticastPushNotification({
        tokens: ['sensitive-token'],
        title: 'Private title',
        body: 'Private body',
      }),
    ).resolves.toEqual({
      status: 'disabled',
      successCount: 0,
      failureCount: 0,
    });
  });
});

describe('FirebaseService.sendDataMessage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getApps as jest.Mock).mockReturnValue([]);
    (initializeApp as jest.Mock).mockReturnValue({ name: 'test-app' });
    (getMessaging as jest.Mock).mockReturnValue({ send: sendMock });
    sendMock.mockResolvedValue('msg-id');
  });

  it('sends a data-only FCM message with high priority and android ttl', async () => {
    const service = new FirebaseService({
      get: jest.fn(
        (key: string) =>
          ({
            'firebase.projectId': 'proj',
            'firebase.clientEmail': 'bot@proj.iam.gserviceaccount.com',
            'firebase.privateKey': 'key',
          })[key],
      ),
    } as unknown as ConfigService);
    service.onModuleInit();

    const result = await service.sendDataMessage({
      token: 'dev-token',
      data: { type: 'call_incoming', callId: 'call-1' },
      androidPriority: 'high',
      ttlMs: 42_500.9,
    });

    expect(result).toEqual({ status: 'success' });
    expect(sendMock).toHaveBeenCalledWith({
      token: 'dev-token',
      data: { type: 'call_incoming', callId: 'call-1' },
      android: { priority: 'high', ttl: 42_500 },
      apns: {
        headers: { 'apns-priority': '5', 'apns-push-type': 'background' },
        payload: { aps: { contentAvailable: true } },
      },
    });
    const sent = sendMock.mock.calls[0][0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('notification');
  });
});

describe('FCM error classification', () => {
  it('clears only permanent invalid registration tokens', () => {
    expect(
      classifyFcmError({ code: 'messaging/registration-token-not-registered' }),
    ).toEqual({
      errorCategory: 'invalid_token',
      retryable: false,
      invalidToken: true,
    });
    expect(classifyFcmError({ code: 'messaging/internal-error' })).toEqual({
      errorCategory: 'transient',
      retryable: true,
      invalidToken: false,
    });
  });

  it('does not retry configuration or unknown permanent failures', () => {
    expect(
      classifyFcmError({ code: 'messaging/mismatched-credential' }),
    ).toMatchObject({
      errorCategory: 'configuration',
      retryable: false,
      invalidToken: false,
    });
    expect(classifyFcmError(new Error('opaque'))).toMatchObject({
      errorCategory: 'permanent',
      retryable: false,
      invalidToken: false,
    });
  });
});

describe('buildPushMessage', () => {
  const base = { token: 't', title: 'Tiêu đề', body: 'Nội dung' };

  it('a collapse key makes a repeat replace the earlier notification', () => {
    const visible = buildPushMessage({
      ...base,
      channelId: 'emergency',
      collapseKey: 'n1',
    });
    expect(visible.android).toMatchObject({
      collapseKey: 'n1',
      notification: { channelId: 'emergency', tag: 'n1' },
    });
    expect(visible.apns?.headers?.['apns-collapse-id']).toBe('n1');

    // Data-only: the app draws it under an id derived from notificationId.
    const dataOnly = buildPushMessage({
      ...base,
      dataOnlyOnAndroid: true,
      collapseKey: 'n1',
    });
    expect(dataOnly.android?.collapseKey).toBe('n1');
    expect(dataOnly.android?.notification).toBeUndefined();

    expect(buildPushMessage(base).android?.collapseKey).toBeUndefined();
  });

  it('sends emergencies with high priority, their channel and time-sensitive APNs', () => {
    expect(
      buildPushMessage({
        ...base,
        data: { type: 'sos_alert', id: 's' },
        channelId: 'emergency',
        urgent: true,
      }),
    ).toEqual({
      token: 't',
      notification: { title: 'Tiêu đề', body: 'Nội dung' },
      data: { type: 'sos_alert', id: 's', channel_id: 'emergency' },
      android: { priority: 'high', notification: { channelId: 'emergency' } },
      apns: {
        headers: { 'apns-push-type': 'alert', 'apns-priority': '10' },
        payload: {
          aps: { sound: 'default', 'interruption-level': 'time-sensitive' },
        },
      },
    });
  });

  it('sends chat data-only to Android with the text in data and an iOS alert in its thread', () => {
    const message = buildPushMessage({
      ...base,
      data: { type: 'message', conversationId: 'c' },
      channelId: 'messages',
      dataOnlyOnAndroid: true,
      threadId: 'c',
    });
    expect(message).not.toHaveProperty('notification');
    expect(message).toEqual({
      token: 't',
      data: {
        type: 'message',
        conversationId: 'c',
        channel_id: 'messages',
        title: 'Tiêu đề',
        body: 'Nội dung',
      },
      android: { priority: 'high' },
      apns: {
        headers: { 'apns-push-type': 'alert', 'apns-priority': '10' },
        payload: {
          aps: {
            sound: 'default',
            alert: { title: 'Tiêu đề', body: 'Nội dung' },
            threadId: 'c',
          },
        },
      },
    });
  });

  it('does not wake a sleeping phone or override Focus for a lost signal', () => {
    const push = buildPushMessage({
      token: 'device',
      title: 'signal',
      body: 'lost',
      data: { type: 'location_signal_lost' },
      dataOnlyOnAndroid: true,
      channelId: 'reminders',
      urgent: false,
    });
    expect(push.android?.priority).toBe('normal');
    expect(push.apns?.payload?.aps['interruption-level']).toBeUndefined();
  });

  it('keeps ordinary pushes at normal Android priority', () => {
    const message = buildPushMessage({ ...base, channelId: 'reminders' });
    expect(message.android).toEqual({
      priority: 'normal',
      notification: { channelId: 'reminders' },
    });
  });
});
