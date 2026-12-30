import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import { FirebaseService } from '../src/infrastructure/firebase/firebase.service';
import { RealtimeGateway } from '../src/infrastructure/realtime/realtime.gateway';
import { SupabaseService } from '../src/infrastructure/supabase/supabase.service';
import { NotificationsRepository } from '../src/modules/notifications/notifications.repository';
import { SosAlertsRepository } from '../src/modules/sos/sos-alerts.repository';
import { phoneKey } from '../src/modules/sos/sos-phone.util';
import { SosNotificationRepairSchedulerService } from '../src/modules/sos/sos-notification-repair-scheduler.service';
import { SosRepository } from '../src/modules/sos/sos.repository';
import { AppModule } from '../src/app.module';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const USER_C = '33333333-3333-4333-8333-333333333333';
const DEVICE_A = '44444444-4444-4444-8444-444444444444';

class InMemorySosRepository {
  events: any[] = [];
  contacts: any[] = [];
  hasLocation = true;
  /** Users no longer sharing an accepted active family with the actor. */
  revokedRecipients = new Set<string>();

  trigger(actorUserId: string, dto: any, requestFingerprint: string) {
    const reused = this.events.find(
      (event) =>
        event.actorUserId === actorUserId &&
        event.clientRequestId === dto.clientRequestId,
    );
    if (reused) {
      return Promise.resolve(
        reused.requestFingerprint === requestFingerprint
          ? { outcome: 'reused', event: reused }
          : { outcome: 'idempotency_conflict' },
      );
    }
    const active = this.events.find(
      (event) => event.actorUserId === actorUserId && event.status === 'active',
    );
    if (active)
      return Promise.resolve({
        outcome: 'already_active',
        eventId: active.id,
        activeClientRequestId: active.clientRequestId,
      });
    if (dto.deviceId && dto.deviceId !== DEVICE_A)
      return Promise.resolve({ outcome: 'invalid_device' });
    const at = new Date();
    const event = {
      id: crypto.randomUUID(),
      actorUserId,
      clientRequestId: dto.clientRequestId,
      requestFingerprint,
      status: 'active',
      // Mirrors the repository: a phone-supplied fix wins over tracking.
      latitude: dto.location?.latitude ?? (this.hasLocation ? 10.7 : null),
      longitude: dto.location?.longitude ?? (this.hasLocation ? 106.6 : null),
      locationAccuracy: dto.location
        ? (dto.location.accuracy ?? null)
        : this.hasLocation
          ? 5
          : null,
      locationRecordedAt:
        dto.location?.recordedAt ?? (this.hasLocation ? at : null),
      note: dto.message ?? null,
      pressedAt: dto.pressedAt ?? null,
      latestLatitude: null,
      latestLongitude: null,
      latestAccuracy: null,
      latestRecordedAt: null,
      triggeredAt: at,
      resolvedAt: null,
      cancelledAt: null,
      handledAt: null,
      handler: null,
      actor: { id: USER_A, fullName: 'User A', avatarUrl: null },
      recipients: [{ recipientUserId: USER_A }, { recipientUserId: USER_B }],
    };
    this.events.push(event);
    return Promise.resolve({ outcome: 'created', event });
  }

  listEventIdsMissingNotifications(from: Date, to: Date) {
    return Promise.resolve(
      this.events
        .filter(
          (e) =>
            e.status === 'active' &&
            e.triggeredAt >= from &&
            e.triggeredAt < to,
        )
        .map((e) => e.id),
    );
  }

  findForRealtime(id: string) {
    return Promise.resolve(this.events.find((e) => e.id === id));
  }

  listHistory(actorUserId: string, query: any, cursor?: any) {
    let rows = this.events.filter((event) => event.actorUserId === actorUserId);
    if (query.status)
      rows = rows.filter((event) => event.status === query.status);
    if (cursor) {
      rows = rows.filter(
        (event) =>
          event.triggeredAt < cursor.triggeredAt ||
          (event.triggeredAt.getTime() === cursor.triggeredAt.getTime() &&
            event.id < cursor.id),
      );
    }
    return Promise.resolve(rows.slice(0, query.limit + 1));
  }

  canResolve(userId: string, event: any) {
    return Promise.resolve(
      event.status === 'active' && event.actorUserId === userId,
    );
  }

  findAuthorized(userId: string, eventId: string) {
    return Promise.resolve(
      this.events.find(
        (event) =>
          event.id === eventId &&
          (event.actorUserId === userId ||
            // Mirrors the repository: membership is re-checked on read.
            (!this.revokedRecipients.has(userId) &&
              event.recipients.some(
                (item: any) => item.recipientUserId === userId,
              ))),
      ) ?? null,
    );
  }

  listAuthorizedRecipientIds(eventId: string, actorUserId: string) {
    const event = this.events.find((item) => item.id === eventId);
    return Promise.resolve(
      (event?.recipients ?? [])
        .map((item: any) => item.recipientUserId)
        .filter(
          (userId: string) =>
            userId !== actorUserId && !this.revokedRecipients.has(userId),
        ),
    );
  }

  updateLocation(actorUserId: string, eventId: string, location: any) {
    const event = this.events.find(
      (item) => item.id === eventId && item.actorUserId === actorUserId,
    );
    if (!event) return Promise.resolve({ outcome: 'not_found' });
    if (event.status !== 'active') {
      return Promise.resolve({
        outcome: 'invalid_state',
        currentStatus: event.status,
      });
    }
    const current = event.latestRecordedAt ?? event.locationRecordedAt;
    if (current && location.recordedAt <= current)
      return Promise.resolve({ outcome: 'stale', event });
    Object.assign(event, {
      latestLatitude: location.latitude,
      latestLongitude: location.longitude,
      latestAccuracy: location.accuracy ?? null,
      latestRecordedAt: location.recordedAt,
    });
    return Promise.resolve({ outcome: 'updated', event });
  }

  transition(actorUserId: string, eventId: string, target: string) {
    const event = this.events.find(
      (item) => item.id === eventId && item.actorUserId === actorUserId,
    );
    if (!event) return Promise.resolve({ outcome: 'not_found' });
    if (event.status === target)
      return Promise.resolve({ outcome: 'unchanged', event });
    if (event.status !== 'active') {
      return Promise.resolve({
        outcome: 'invalid_state',
        currentStatus: event.status,
      });
    }
    event.status = target;
    if (target === 'resolved') event.resolvedAt = new Date();
    if (target === 'cancelled') event.cancelledAt = new Date();
    return Promise.resolve({ outcome: 'updated', event });
  }

  createContact(ownerUserId: string, dto: any) {
    if (dto.contactUserId && dto.contactUserId !== USER_B)
      return Promise.resolve({ outcome: 'invalid_link' });
    if (
      this.contacts.some(
        (contact) =>
          contact.ownerUserId === ownerUserId && contact.phone === dto.phone,
      )
    ) {
      return Promise.resolve({ outcome: 'duplicate' });
    }
    const now = new Date();
    const contact = {
      id: crypto.randomUUID(),
      ownerUserId,
      contactName: dto.contactName,
      phone: dto.phone,
      priority: dto.priority,
      isActive: true,
      linkedUser: dto.contactUserId
        ? { id: USER_B, fullName: 'User B', avatarUrl: null }
        : null,
      createdAt: now,
      updatedAt: now,
    };
    this.contacts.push(contact);
    return Promise.resolve({
      outcome: 'created',
      contact: this.safeContact(contact),
    });
  }

  listContacts(ownerUserId: string, query: any) {
    const rows = this.contacts
      .filter(
        (contact) =>
          contact.ownerUserId === ownerUserId &&
          (query.active === undefined || contact.isActive === query.active),
      )
      .map((contact) => this.safeContact(contact));
    return Promise.resolve({ rows, total: rows.length });
  }

  updateContact(ownerUserId: string, contactId: string, dto: any) {
    const contact = this.contacts.find(
      (item) => item.id === contactId && item.ownerUserId === ownerUserId,
    );
    if (!contact) return Promise.resolve({ outcome: 'not_found' });
    Object.assign(contact, dto, { updatedAt: new Date() });
    return Promise.resolve({
      outcome: 'updated',
      contact: this.safeContact(contact),
    });
  }

  deleteContact(ownerUserId: string, contactId: string) {
    const index = this.contacts.findIndex(
      (item) => item.id === contactId && item.ownerUserId === ownerUserId,
    );
    if (index < 0) return Promise.resolve({ count: 0 });
    this.contacts.splice(index, 1);
    return Promise.resolve({ count: 1 });
  }

  private safeContact(contact: any) {
    const { ownerUserId: _owner, ...safe } = contact;
    return safe;
  }
}

/** Mirrors SosAlertsRepository: targets are one SOS contact and USER_B. */
class InMemorySosAlertsRepository {
  listPushDeliveries(_eventId: string, _recipientIds: string[]) {
    return Promise.resolve([]);
  }
  dispatches: any[] = [];
  smsFailureNotified: string[] = [];
  readonly targets = [
    {
      kind: 'sos_contact',
      name: 'Con trai',
      phone: '+84911111111',
      userId: null,
      sosContactId: '55555555-5555-4555-8555-555555555555',
      priority: 1,
      age: null,
      canManage: false,
      call: true,
      sms: true,
    },
    {
      kind: 'family_member',
      name: 'User B',
      phone: '+84922222222',
      userId: USER_B,
      sosContactId: null,
      priority: null,
      age: 40,
      canManage: true,
      call: false,
      sms: true,
    },
  ];
  constructor(private readonly sos: InMemorySosRepository) {}

  listAlertTargets(userId: string) {
    return Promise.resolve(userId === USER_A ? this.targets : []);
  }

  recordDispatches(actorUserId: string, eventId: string, items: any[]) {
    const event = this.sos.events.find(
      (item) => item.id === eventId && item.actorUserId === actorUserId,
    );
    if (!event) return Promise.resolve({ outcome: 'not_found' });
    let ignored = 0;
    const failedSmsDispatchIds: string[] = [];
    for (const item of items) {
      const target = this.targets.find(
        (candidate) => phoneKey(candidate.phone) === phoneKey(item.phone),
      );
      if (!target) {
        ignored++;
        continue;
      }
      let row = this.dispatches.find(
        (candidate) =>
          candidate.sosEventId === eventId &&
          candidate.channel === item.channel &&
          candidate.kind === item.kind &&
          candidate.phone === target.phone &&
          candidate.round === item.round,
      );
      const wasFailed = row?.status === 'failed';
      if (!row) {
        row = { id: crypto.randomUUID(), sosEventId: eventId };
        this.dispatches.push(row);
      }
      Object.assign(row, item, {
        phone: target.phone,
        simSlot: item.simSlot ?? null,
        errorCategory: item.errorCategory ?? null,
        targetUser: target.userId
          ? { id: target.userId, fullName: target.name }
          : null,
        sosContact: target.sosContactId
          ? { id: target.sosContactId, contactName: target.name }
          : null,
      });
      if (
        event.status === 'active' &&
        item.channel === 'sms' &&
        item.status === 'failed' &&
        !wasFailed &&
        target.userId
      )
        failedSmsDispatchIds.push(row.id);
    }
    return Promise.resolve({
      outcome: 'recorded',
      dispatches: this.dispatches.filter((row) => row.sosEventId === eventId),
      ignored,
      failedSmsDispatchIds,
    });
  }

  listDispatches(eventId: string) {
    return Promise.resolve(
      this.dispatches.filter((row) => row.sosEventId === eventId),
    );
  }

  acknowledge(userId: string, eventId: string) {
    const event = this.sos.events.find(
      (item) =>
        item.id === eventId &&
        item.actorUserId !== userId &&
        !this.sos.revokedRecipients.has(userId) &&
        item.recipients.some((r: any) => r.recipientUserId === userId),
    );
    if (!event) return Promise.resolve({ outcome: 'not_found' });
    if (event.handledAt)
      return Promise.resolve({ outcome: 'unchanged', event });
    if (event.status !== 'active') {
      return Promise.resolve({
        outcome: 'invalid_state',
        currentStatus: event.status,
      });
    }
    event.handledAt = new Date();
    event.handler = { id: userId, fullName: 'User B', avatarUrl: null };
    return Promise.resolve({ outcome: 'acknowledged', event });
  }
}

class InMemoryNotificationsRepository {
  notifications: any[] = [];
  deliveries: any[] = [];
  constructor(private readonly sos: InMemorySosRepository) {}

  createFromSosDispatchFailures(dispatchIds: string[]) {
    return Promise.resolve(
      dispatchIds.map((dispatchId) => {
        const notification = {
          id: crypto.randomUUID(),
          recipient_user_id: USER_B,
          sourceEventId: dispatchId,
          family_id: null,
          notification_type: 'sos_sms_failed',
          title: 'SMS khẩn cấp không gửi được',
          message: 'SMS failed',
          metadata: { dispatchId },
          is_read: false,
          read_at: null,
          created_at: new Date(),
        };
        this.notifications.push(notification);
        return {
          notification: this.safe(notification),
          recipientUserId: USER_B,
        };
      }),
    );
  }

  createFromSosEvent(eventId: string) {
    const event = this.sos.events.find((item) => item.id === eventId);
    if (!event) return Promise.resolve([]);
    const created: any[] = [];
    event.recipients.forEach((recipient: any) => {
      if (
        this.notifications.some(
          (notification) =>
            notification.recipient_user_id === recipient.recipientUserId &&
            notification.sourceEventId === eventId,
        )
      )
        return;
      const notification = {
        id: crypto.randomUUID(),
        recipient_user_id: recipient.recipientUserId,
        sourceEventId: eventId,
        family_id: null,
        notification_type: 'sos_alert',
        title: 'Emergency SOS',
        message: 'User A needs help.',
        metadata: {
          sosEventId: eventId,
          occurredAt: event.triggeredAt.toISOString(),
        },
        is_read: false,
        read_at: null,
        created_at: new Date(),
      };
      this.notifications.push(notification);
      const tokenCount = recipient.recipientUserId === USER_B ? 3 : 1;
      for (let index = 0; index < tokenCount; index++) {
        this.deliveries.push({
          id: crypto.randomUUID(),
          notificationId: notification.id,
          status: 'pending',
          attemptCount: 0,
          device: {
            id: crypto.randomUUID(),
            fcmToken: `safe-token-${recipient.recipientUserId}-${index}`,
            isActive: true,
          },
          notification: {
            id: notification.id,
            title: notification.title,
            message: notification.message,
            notification_type: notification.notification_type,
            metadata: notification.metadata,
            profiles_notifications_recipient_user_idToprofiles: {
              UserSetting: { pushNotificationsEnabled: true },
            },
          },
        });
      }
      created.push({
        notification: this.safe(notification),
        recipientUserId: recipient.recipientUserId,
      });
    });
    return Promise.resolve(created);
  }

  createFromGeofenceEvent() {
    return Promise.resolve([]);
  }

  claimInitialDeliveries(notificationId: string) {
    return Promise.resolve(
      this.deliveries.filter(
        (delivery) =>
          delivery.notificationId === notificationId &&
          delivery.status === 'pending',
      ),
    );
  }

  renewDeliveryLease() {
    return Promise.resolve(true);
  }

  recordDeliveryAttempt(id: string, result: any) {
    const delivery = this.deliveries.find((item) => item.id === id);
    Object.assign(delivery, result, {
      attemptCount: delivery.attemptCount + 1,
    });
    return Promise.resolve({ count: 1 });
  }

  clearInvalidToken() {
    return Promise.resolve({ count: 1 });
  }

  listOwned(userId: string, query: any) {
    return Promise.resolve(
      this.notifications
        .filter(
          (row) =>
            row.recipient_user_id === userId &&
            (query.read === 'all' ||
              (query.read === 'read' && row.is_read) ||
              (query.read === 'unread' && !row.is_read)) &&
            (!query.type || query.type.includes(row.notification_type)),
        )
        .slice(0, query.limit + 1)
        .map((row) => this.safe(row)),
    );
  }

  findOwned(userId: string, notificationId: string) {
    const row = this.notifications.find(
      (item) => item.id === notificationId && item.recipient_user_id === userId,
    );
    return Promise.resolve(row ? this.safe(row) : null);
  }

  unreadCount(userId: string) {
    return Promise.resolve(
      this.notifications.filter(
        (item) => item.recipient_user_id === userId && !item.is_read,
      ).length,
    );
  }

  markRead(userId: string, notificationId: string) {
    const row = this.notifications.find(
      (item) => item.id === notificationId && item.recipient_user_id === userId,
    );
    if (!row) return Promise.resolve(null);
    if (!row.is_read) {
      row.is_read = true;
      row.read_at = new Date();
    }
    return Promise.resolve(this.safe(row));
  }

  markAllRead(userId: string) {
    let count = 0;
    this.notifications.forEach((row) => {
      if (row.recipient_user_id === userId && !row.is_read) {
        row.is_read = true;
        row.read_at = new Date();
        count++;
      }
    });
    return Promise.resolve({ count });
  }

  private safe(row: any) {
    const {
      recipient_user_id: _recipient,
      sourceEventId: _source,
      ...safe
    } = row;
    return safe;
  }
}

describe('Phase 7 SOS / Emergency (e2e)', () => {
  let app: INestApplication<App>;
  const sos = new InMemorySosRepository();
  const notifications = new InMemoryNotificationsRepository(sos);
  const alerts = new InMemorySosAlertsRepository(sos);
  const firebase = { sendPushNotification: jest.fn() };
  const realtime = { emitToUser: jest.fn() };
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    firebase.sendPushNotification.mockResolvedValue({ status: 'success' });
    const fixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SupabaseService)
      .useValue({
        verifyToken: jest.fn((token: string) => {
          const users: Record<string, string> = {
            'token-a': USER_A,
            'token-b': USER_B,
            'token-c': USER_C,
          };
          return Promise.resolve(users[token] ? { id: users[token] } : null);
        }),
      })
      .overrideProvider(PrismaService)
      .useValue({
        profile: { findFirst: jest.fn(), findUnique: jest.fn() },
        familyMember: { findFirst: jest.fn() },
        conversationMember: { findFirst: jest.fn() },
      })
      .overrideProvider(SosRepository)
      .useValue(sos)
      .overrideProvider(SosAlertsRepository)
      .useValue(alerts)
      .overrideProvider(NotificationsRepository)
      .useValue(notifications)
      .overrideProvider(FirebaseService)
      .useValue(firebase)
      .overrideProvider(RealtimeGateway)
      .useValue(realtime)
      .compile();
    app = fixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  let firstEventId: string;
  let firstRequestId: string;

  it('A: creates a located manual SOS and one authorized notification with three device deliveries', async () => {
    firstRequestId = crypto.randomUUID();
    const response = await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({
        clientRequestId: firstRequestId,
        deviceId: DEVICE_A,
        message: 'Help me',
      })
      .expect(201);
    firstEventId = response.body.data.id;
    expect(response.body.data.location).toMatchObject({ available: true });
    const recipientNotifications = notifications.notifications.filter(
      (item) =>
        item.recipient_user_id === USER_B &&
        item.sourceEventId === firstEventId,
    );
    expect(recipientNotifications).toHaveLength(1);
    expect(
      notifications.deliveries.filter(
        (item) => item.notificationId === recipientNotifications[0].id,
      ),
    ).toHaveLength(3);
    await request(app.getHttpServer())
      .get('/api/v1/notifications?type=sos_alert')
      .set(auth('token-b'))
      .expect(200)
      .expect((result) => expect(result.body.data).toHaveLength(1));
    await request(app.getHttpServer())
      .get('/api/v1/notifications/unread-count')
      .set(auth('token-b'))
      .expect(200)
      .expect((result) => expect(result.body.data.count).toBe(1));
  });

  it('B: reuses the same request ID without duplicate SOS or notifications', async () => {
    const repeated = await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({
        clientRequestId: firstRequestId,
        deviceId: DEVICE_A,
        message: 'Help me',
      })
      .expect(201);
    expect(repeated.body.data.id).toBe(firstEventId);
    expect(
      sos.events.filter((event) => event.id === firstEventId),
    ).toHaveLength(1);
    expect(
      notifications.notifications.filter(
        (item) =>
          item.sourceEventId === firstEventId &&
          item.recipient_user_id === USER_B,
      ),
    ).toHaveLength(1);
  });

  it('C/F: accepts no-location SOS after resolution and enforces terminal state transitions', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${firstEventId}/resolve`)
      .set(auth('token-a'))
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${firstEventId}/resolve`)
      .set(auth('token-a'))
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${firstEventId}/cancel`)
      .set(auth('token-a'))
      .send({})
      .expect(422);

    sos.hasLocation = false;
    const noLocation = await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({ clientRequestId: crypto.randomUUID() })
      .expect(201);
    expect(noLocation.body.data.location).toEqual({
      available: false,
      latitude: null,
      longitude: null,
      accuracy: null,
      recordedAt: null,
    });
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${noLocation.body.data.id}/cancel`)
      .set(auth('token-a'))
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${noLocation.body.data.id}/resolve`)
      .set(auth('token-a'))
      .send({})
      .expect(422);
  });

  it('uses the phone emergency location when no tracked location exists', async () => {
    sos.hasLocation = false; // e.g. location sharing is off
    const recordedAt = new Date(Date.now() - 1000).toISOString();
    const response = await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({
        clientRequestId: crypto.randomUUID(),
        location: {
          latitude: 21.03,
          longitude: 105.85,
          accuracy: 8,
          recordedAt,
        },
      })
      .expect(201);
    expect(response.body.data.location).toMatchObject({
      available: true,
      latitude: 21.03,
      longitude: 105.85,
      accuracy: 8,
    });
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${response.body.data.id}/cancel`)
      .set(auth('token-a'))
      .send({})
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({
        clientRequestId: crypto.randomUUID(),
        location: { latitude: 95, longitude: 105.85, recordedAt },
      })
      .expect(400);
  });

  it('D: unrelated users cannot read or mutate SOS and receive no notification', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/sos/${firstEventId}`)
      .set(auth('token-c'))
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${firstEventId}/resolve`)
      .set(auth('token-c'))
      .send({})
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/${firstEventId}/cancel`)
      .set(auth('token-c'))
      .send({})
      .expect(404);
    expect(
      notifications.notifications.filter(
        (item) => item.recipient_user_id === USER_C,
      ),
    ).toHaveLength(0);
  });

  it('E: retains SOS and Notification when mocked FCM delivery fails', async () => {
    firebase.sendPushNotification.mockResolvedValue({
      status: 'failure',
      errorCategory: 'permanent',
      retryable: false,
      invalidToken: false,
    });
    sos.hasLocation = true;
    const response = await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({ clientRequestId: crypto.randomUUID() })
      .expect(201);
    const eventId = response.body.data.id;
    expect(sos.events.some((event) => event.id === eventId)).toBe(true);
    expect(
      notifications.notifications.some(
        (item) =>
          item.sourceEventId === eventId && item.recipient_user_id === USER_B,
      ),
    ).toBe(true);
  });

  it('G: emergency contact CRUD and ownership are enforced', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/sos/contacts')
      .set(auth('token-a'))
      .send({
        contactName: 'Parent',
        phone: '+84 912 345 678',
        contactUserId: USER_B,
        priority: 1,
      })
      .expect(201);
    const contactId = created.body.data.id;
    await request(app.getHttpServer())
      .get('/api/v1/sos/contacts')
      .set(auth('token-a'))
      .expect(200)
      .expect((result) => expect(result.body.data).toHaveLength(1));
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/contacts/${contactId}`)
      .set(auth('token-b'))
      .send({ contactName: 'Stolen' })
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/api/v1/sos/contacts/${contactId}`)
      .set(auth('token-b'))
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/api/v1/sos/contacts/${contactId}`)
      .set(auth('token-a'))
      .send({ contactName: 'Updated Parent' })
      .expect(200);
    await request(app.getHttpServer())
      .delete(`/api/v1/sos/contacts/${contactId}`)
      .set(auth('token-a'))
      .expect(204);
  });

  it('serializes concurrent retries into one logical SOS incident', async () => {
    for (const event of sos.events.filter((item) => item.status === 'active')) {
      event.status = 'resolved';
      event.resolvedAt = new Date();
    }
    const key = crypto.randomUUID();
    const body = { clientRequestId: key, message: 'Concurrent retry' };
    const [first, second] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/sos')
        .set(auth('token-a'))
        .send(body)
        .expect(201),
      request(app.getHttpServer())
        .post('/api/v1/sos')
        .set(auth('token-a'))
        .send(body)
        .expect(201),
    ]);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(
      sos.events.filter((event) => event.clientRequestId === key),
    ).toHaveLength(1);
    expect(
      notifications.notifications.filter(
        (item) =>
          item.sourceEventId === first.body.data.id &&
          item.recipient_user_id === USER_B,
      ),
    ).toHaveLength(1);
  });

  it('rejects spoofing, foreign devices, and conflicting idempotency payloads', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({ clientRequestId: crypto.randomUUID(), userId: USER_B })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({ clientRequestId: crypto.randomUUID(), recipientIds: [USER_C] })
      .expect(400);
    sos.events.find((event) => event.status === 'active')!.status = 'resolved';
    await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({
        clientRequestId: crypto.randomUUID(),
        deviceId: crypto.randomUUID(),
      })
      .expect(404);
    const key = crypto.randomUUID();
    await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({ clientRequestId: key, message: 'first' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({ clientRequestId: key, message: 'changed' })
      .expect(409);
  });

  describe('offline press, then reconnect', () => {
    const B_TOKENS = [0, 1, 2].map((index) => `safe-token-${USER_B}-${index}`);
    const resolveActive = () => {
      for (const event of sos.events.filter((e) => e.status === 'active')) {
        event.status = 'resolved';
        event.resolvedAt = new Date();
      }
    };
    const emitsTo = (userId: string, name: string) =>
      realtime.emitToUser.mock.calls.filter(
        ([recipient, event]) => recipient === userId && event === name,
      );
    const pushesToB = () =>
      firebase.sendPushNotification.mock.calls.filter(([input]) =>
        B_TOKENS.includes(input.token),
      );
    const notificationsOf = (userId: string, eventId: string) =>
      notifications.notifications.filter(
        (item) =>
          item.recipient_user_id === userId && item.sourceEventId === eventId,
      );
    const post = (body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post('/api/v1/sos')
        .set(auth('token-a'))
        .send(body);

    beforeEach(() => {
      resolveActive();
      realtime.emitToUser.mockClear();
      firebase.sendPushNotification.mockReset();
      firebase.sendPushNotification.mockResolvedValue({ status: 'success' });
    });

    it('queued while offline: the first request to reach the server alerts each recipient once', async () => {
      // Pressed (and GPS fixed) 5 minutes ago with no network; the phone
      // kept the same clientRequestId and body in its outbox.
      const pressedAt = new Date(Date.now() - 5 * 60 * 1000);
      const key = crypto.randomUUID();
      const response = await post({
        clientRequestId: key,
        message: 'Offline SOS',
        location: {
          latitude: 21.03,
          longitude: 105.85,
          accuracy: 10,
          recordedAt: pressedAt.toISOString(),
        },
      }).expect(201);
      const event = response.body.data;

      // Server time of arrival, not press time: the difference is the
      // offline queue delay that recipients would otherwise not see.
      const triggeredAt = new Date(event.triggeredAt).getTime();
      expect(new Date(event.location.recordedAt).getTime()).toBe(
        pressedAt.getTime(),
      );
      expect(triggeredAt - pressedAt.getTime()).toBeGreaterThanOrEqual(
        5 * 60 * 1000,
      );

      expect(notificationsOf(USER_B, event.id)).toHaveLength(1);
      expect(emitsTo(USER_B, 'sos.created')).toHaveLength(1);
      expect(emitsTo(USER_B, 'notification.created')).toHaveLength(1);
      expect(pushesToB()).toHaveLength(3); // one per B device

      // Latency anchors a recipient can use: occurredAt is the server
      // triggeredAt, carried in the notification and the realtime DTO.
      const [notification] = notificationsOf(USER_B, event.id);
      expect(notification.metadata.occurredAt).toBe(event.triggeredAt);
      expect(emitsTo(USER_B, 'sos.created')[0][2]).toMatchObject({
        id: event.id,
        triggeredAt: new Date(event.triggeredAt),
      });
      // The FCM payload carries ids only, never coordinates.
      const pushData = pushesToB()[0][0].data;
      expect(pushData).toMatchObject({
        type: 'sos_alert',
        sosEventId: event.id,
      });
      expect(JSON.stringify(pushData)).not.toContain('21.03');
    });

    it('response lost after commit: retries with the same key never alert twice', async () => {
      const key = crypto.randomUUID();
      const firstFix = {
        latitude: 21.03,
        longitude: 105.85,
        recordedAt: new Date(Date.now() - 60_000).toISOString(),
      };
      const first = await post({
        clientRequestId: key,
        message: 'Lost response',
        location: firstFix,
      }).expect(201);
      realtime.emitToUser.mockClear();
      firebase.sendPushNotification.mockClear();

      // Back online: the outbox resends the same key several times (backoff),
      // one of them with a fresher GPS fix.
      for (const latitude of [21.03, 21.04, 21.05]) {
        const retry = await post({
          clientRequestId: key,
          message: 'Lost response',
          location: {
            ...firstFix,
            latitude,
            recordedAt: new Date().toISOString(),
          },
        }).expect(201);
        expect(retry.body.data.id).toBe(first.body.data.id);
        // The original snapshot is kept (location is not fingerprinted).
        expect(retry.body.data.location.latitude).toBe(21.03);
      }

      expect(sos.events.filter((e) => e.clientRequestId === key)).toHaveLength(
        1,
      );
      expect(notificationsOf(USER_B, first.body.data.id)).toHaveLength(1);
      expect(emitsTo(USER_B, 'sos.created')).toHaveLength(0);
      expect(emitsTo(USER_B, 'notification.created')).toHaveLength(0);
      expect(pushesToB()).toHaveLength(0);
    });

    it('a new key while the first SOS is still active is refused, not duplicated', async () => {
      const first = await post({ clientRequestId: crypto.randomUUID() }).expect(
        201,
      );
      realtime.emitToUser.mockClear();
      firebase.sendPushNotification.mockClear();

      const second = await post({
        clientRequestId: crypto.randomUUID(),
      }).expect(409);
      expect(second.body.error.code).toBe('SOS_ALREADY_ACTIVE');
      expect(second.body.error.details.activeClientRequestId).toBe(
        sos.events.find((event) => event.id === first.body.data.id)
          .clientRequestId,
      );
      expect(
        sos.events.filter(
          (e) => e.actorUserId === USER_A && e.status === 'active',
        ),
      ).toHaveLength(1);
      expect(notificationsOf(USER_B, first.body.data.id)).toHaveLength(1);
      expect(emitsTo(USER_B, 'notification.created')).toHaveLength(0);
      expect(pushesToB()).toHaveLength(0);
    });

    it('a changed body under the same key is a conflict (the outbox must replay it unchanged)', async () => {
      const key = crypto.randomUUID();
      await post({ clientRequestId: key, message: 'first' }).expect(201);
      const conflict = await post({
        clientRequestId: key,
        message: 'edited while offline',
      }).expect(409);
      expect(conflict.body.error.code).toBe('SOS_IDEMPOTENCY_CONFLICT');
    });

    it('repairs a failed notification without a phone retry and alerts once', async () => {
      const failure = jest
        .spyOn(notifications, 'createFromSosEvent')
        .mockRejectedValueOnce(new Error('write failed'));
      const response = await post({
        clientRequestId: crypto.randomUUID(),
      }).expect(201);
      failure.mockRestore();
      const { id, triggeredAt } = response.body.data;
      const scheduler = app.get(SosNotificationRepairSchedulerService);
      const at = (seconds: number) =>
        new Date(Date.parse(triggeredAt) + seconds * 1000);
      await scheduler.runDue(at(10));
      expect(notificationsOf(USER_B, id)).toHaveLength(0);
      await scheduler.runDue(at(60));
      await scheduler.runDue(at(90));
      expect(notificationsOf(USER_B, id)).toHaveLength(1);
      expect(emitsTo(USER_B, 'notification.created')).toHaveLength(1);
      expect(emitsTo(USER_B, 'sos.created')).toHaveLength(1);
      expect(pushesToB()).toHaveLength(3);
    });

    it('notification step failed on the first attempt: the same-key retry alerts exactly once', async () => {
      const spy = jest
        .spyOn(notifications, 'createFromSosEvent')
        .mockRejectedValueOnce(new Error('connection reset'));
      const key = crypto.randomUUID();
      const first = await post({ clientRequestId: key }).expect(201);
      const eventId = first.body.data.id;
      expect(notificationsOf(USER_B, eventId)).toHaveLength(0);
      expect(pushesToB()).toHaveLength(0);

      await post({ clientRequestId: key }).expect(201);
      await post({ clientRequestId: key }).expect(201);
      spy.mockRestore();

      expect(notificationsOf(USER_B, eventId)).toHaveLength(1);
      expect(emitsTo(USER_B, 'notification.created')).toHaveLength(1);
      expect(pushesToB()).toHaveLength(3);
      // The retry that had to create the notification also tells the
      // recipient's open app, once.
      expect(emitsTo(USER_B, 'sos.created')).toHaveLength(1);
    });

    it('a queued SOS keeps the press time and recipients see it was late', async () => {
      const pressedAt = new Date(Date.now() - 20 * 60 * 1000);
      const response = await post({
        clientRequestId: crypto.randomUUID(),
        pressedAt: pressedAt.toISOString(),
      }).expect(201);
      const event = response.body.data;
      expect(new Date(event.pressedAt).getTime()).toBe(pressedAt.getTime());
      expect(emitsTo(USER_B, 'sos.created')[0][2]).toMatchObject({
        pressedAt,
      });
      const detail = await request(app.getHttpServer())
        .get(`/api/v1/sos/${event.id}`)
        .set(auth('token-b'))
        .expect(200);
      expect(detail.body.data.pressedAt).toBe(event.pressedAt);

      await post({
        clientRequestId: crypto.randomUUID(),
        pressedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      }).expect(400);
    });
  });

  describe('location refined after the trigger', () => {
    let eventId: string;
    const triggerFixAt = new Date(Date.now() - 2 * 60 * 1000);
    const send = (token: string, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`/api/v1/sos/${eventId}/location`)
        .set(auth(token))
        .send(body);

    beforeAll(async () => {
      for (const event of sos.events.filter((e) => e.status === 'active')) {
        event.status = 'resolved';
      }
      const created = await request(app.getHttpServer())
        .post('/api/v1/sos')
        .set(auth('token-a'))
        .send({
          clientRequestId: crypto.randomUUID(),
          location: {
            latitude: 21.03,
            longitude: 105.85,
            accuracy: 900,
            recordedAt: triggerFixAt.toISOString(),
          },
        })
        .expect(201);
      eventId = created.body.data.id;
    });

    beforeEach(() => realtime.emitToUser.mockClear());

    it('the actor sends a newer fix; recipients get an id-only event and the new location on read', async () => {
      const recordedAt = new Date();
      const response = await send('token-a', {
        latitude: 21.0405,
        longitude: 105.8512,
        accuracy: 12,
        recordedAt: recordedAt.toISOString(),
      }).expect(200);
      expect(response.body.data.location).toMatchObject({
        latitude: 21.0405,
        accuracy: 12,
      });
      const emitted = realtime.emitToUser.mock.calls.filter(
        ([userId, name]) =>
          userId === USER_B && name === 'sos.location_updated',
      );
      expect(emitted).toHaveLength(1);
      expect(JSON.stringify(emitted[0][2])).not.toContain('21.0405');
      const detail = await request(app.getHttpServer())
        .get(`/api/v1/sos/${eventId}`)
        .set(auth('token-b'))
        .expect(200);
      expect(detail.body.data.location.latitude).toBe(21.0405);
    });

    it('an older fix changes nothing and emits nothing', async () => {
      const response = await send('token-a', {
        latitude: 1,
        longitude: 1,
        recordedAt: triggerFixAt.toISOString(),
      }).expect(200);
      expect(response.body.data.location.latitude).toBe(21.0405);
      expect(realtime.emitToUser).not.toHaveBeenCalled();
    });

    it('only the actor may send it, and a removed recipient is not told', async () => {
      await send('token-b', {
        latitude: 1,
        longitude: 1,
        recordedAt: new Date().toISOString(),
      }).expect(404);
      sos.revokedRecipients.add(USER_B);
      try {
        await send('token-a', {
          latitude: 21.05,
          longitude: 105.86,
          recordedAt: new Date(Date.now() + 1000).toISOString(),
        }).expect(200);
        expect(
          realtime.emitToUser.mock.calls.some(([userId]) => userId === USER_B),
        ).toBe(false);
      } finally {
        sos.revokedRecipients.delete(USER_B);
      }
    });

    it('a closed incident refuses new locations', async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/sos/${eventId}/resolve`)
        .set(auth('token-a'))
        .send({})
        .expect(200);
      const response = await send('token-a', {
        latitude: 21.06,
        longitude: 105.87,
        recordedAt: new Date(Date.now() + 2000).toISOString(),
      }).expect(422);
      expect(response.body.error.code).toBe('SOS_INVALID_STATE');
    });
  });

  describe('SMS and calls from the actor SIM', () => {
    let eventId: string;
    const report = (token: string, dispatches: unknown[]) =>
      request(app.getHttpServer())
        .post(`/api/v1/sos/${eventId}/dispatches`)
        .set(auth(token))
        .send({ dispatches });

    beforeAll(async () => {
      for (const event of sos.events.filter((e) => e.status === 'active')) {
        event.status = 'resolved';
      }
      const created = await request(app.getHttpServer())
        .post('/api/v1/sos')
        .set(auth('token-a'))
        .send({ clientRequestId: crypto.randomUUID() })
        .expect(201);
      eventId = created.body.data.id;
    });

    it('serves the ordered targets on a route that is not an SOS id', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/sos/alert-targets')
        .set(auth('token-a'))
        .expect(200);
      expect(response.body.data.map((item: any) => item.kind)).toEqual([
        'sos_contact',
        'family_member',
      ]);
      expect(JSON.stringify(response.body)).not.toContain('dateOfBirth');
    });

    it('stores reports idempotently, ignores unknown numbers and pushes a failed SMS', async () => {
      realtime.emitToUser.mockClear();
      const attemptedAt = new Date().toISOString();
      const first = await report('token-a', [
        { channel: 'sms', phone: '0922222222', status: 'failed', attemptedAt },
        { channel: 'sms', phone: '+84911111111', status: 'sent', attemptedAt },
        { channel: 'sms', phone: '+84999999999', status: 'sent', attemptedAt },
      ]).expect(200);
      expect(first.body.data).toHaveLength(2);
      expect(first.body.ignored).toBe(1);
      expect(
        notifications.notifications.filter(
          (item) => item.notification_type === 'sos_sms_failed',
        ),
      ).toHaveLength(1);
      expect(
        realtime.emitToUser.mock.calls.filter(
          ([userId, name]) =>
            userId === USER_B && name === 'notification.created',
        ),
      ).toHaveLength(1);

      // The outbox resends the same report: nothing new is stored or pushed.
      await report('token-a', [
        { channel: 'sms', phone: '0922222222', status: 'failed', attemptedAt },
      ]).expect(200);
      expect(alerts.dispatches).toHaveLength(2);
      expect(
        notifications.notifications.filter(
          (item) => item.notification_type === 'sos_sms_failed',
        ),
      ).toHaveLength(1);
    });

    it('only the actor reports; recipients read masked numbers', async () => {
      await report('token-b', [
        {
          channel: 'sms',
          phone: '+84911111111',
          status: 'sent',
          attemptedAt: new Date().toISOString(),
        },
      ]).expect(404);
      const forB = await request(app.getHttpServer())
        .get(`/api/v1/sos/${eventId}/dispatches`)
        .set(auth('token-b'))
        .expect(200);
      expect(JSON.stringify(forB.body)).not.toContain('911111111');
      expect(forB.body.pushDeliveries).toEqual([]);
      await request(app.getHttpServer())
        .get(`/api/v1/sos/${eventId}/dispatches`)
        .set(auth('token-c'))
        .expect(404);
    });

    it('a recipient acknowledges once; the actor phone is told to stop calling', async () => {
      realtime.emitToUser.mockClear();
      await request(app.getHttpServer())
        .post(`/api/v1/sos/${eventId}/acknowledge`)
        .set(auth('token-a'))
        .send({})
        .expect(404);
      const response = await request(app.getHttpServer())
        .post(`/api/v1/sos/${eventId}/acknowledge`)
        .set(auth('token-b'))
        .send({})
        .expect(200);
      expect(response.body.data.handledBy).toMatchObject({ id: USER_B });
      expect(
        realtime.emitToUser.mock.calls.filter(
          ([userId, name]) => userId === USER_A && name === 'sos.acknowledged',
        ),
      ).toHaveLength(1);
      await request(app.getHttpServer())
        .post(`/api/v1/sos/${eventId}/acknowledge`)
        .set(auth('token-b'))
        .send({})
        .expect(200);
      const detail = await request(app.getHttpServer())
        .get(`/api/v1/sos/${eventId}`)
        .set(auth('token-a'))
        .expect(200);
      expect(detail.body.data.handledAt).not.toBeNull();
    });
  });

  it('a recipient removed from the family can no longer read the SOS or its location', async () => {
    for (const event of sos.events.filter((e) => e.status === 'active')) {
      event.status = 'resolved';
    }
    const created = await request(app.getHttpServer())
      .post('/api/v1/sos')
      .set(auth('token-a'))
      .send({
        clientRequestId: crypto.randomUUID(),
        location: {
          latitude: 21.03,
          longitude: 105.85,
          recordedAt: new Date().toISOString(),
        },
      })
      .expect(201);
    const eventId = created.body.data.id;

    const before = await request(app.getHttpServer())
      .get(`/api/v1/sos/${eventId}`)
      .set(auth('token-b'))
      .expect(200);
    expect(before.body.data.location.latitude).toBe(21.03);

    sos.revokedRecipients.add(USER_B);
    try {
      const after = await request(app.getHttpServer())
        .get(`/api/v1/sos/${eventId}`)
        .set(auth('token-b'))
        .expect(404);
      expect(JSON.stringify(after.body)).not.toContain('21.03');
      // The actor keeps their own incident.
      await request(app.getHttpServer())
        .get(`/api/v1/sos/${eventId}`)
        .set(auth('token-a'))
        .expect(200);
      // The old sos_alert notification stays, but carries no coordinates.
      const list = await request(app.getHttpServer())
        .get('/api/v1/notifications?type=sos_alert')
        .set(auth('token-b'))
        .expect(200);
      expect(JSON.stringify(list.body)).not.toContain('21.03');
      expect(JSON.stringify(list.body)).not.toContain('105.85');
    } finally {
      sos.revokedRecipients.delete(USER_B);
    }
  });

  afterAll(async () => app.close());
});
