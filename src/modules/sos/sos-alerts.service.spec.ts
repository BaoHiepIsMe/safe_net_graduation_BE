import { ErrorCode } from '../../common/constants/error-codes';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { SosAlertsRepository } from './sos-alerts.repository';
import { SosAlertsService } from './sos-alerts.service';
import { SosRepository } from './sos.repository';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const RECIPIENT = '22222222-2222-4222-8222-222222222222';
const EVENT = '33333333-3333-4333-8333-333333333333';
const at = new Date('2026-12-04T03:00:00.000Z');

const dispatch = {
  id: 'd-1',
  channel: 'sms',
  kind: 'alert',
  round: 1,
  phone: '+84912345678',
  simSlot: 0,
  status: 'failed',
  errorCategory: 'generic_failure',
  attemptedAt: at,
  targetUser: { id: RECIPIENT, fullName: 'Recipient' },
  sosContact: { id: 'c-1', contactName: 'Con trai' },
};

const event = (overrides: Record<string, unknown> = {}) => ({
  id: EVENT,
  actorUserId: ACTOR,
  clientRequestId: 'r',
  status: 'active',
  latitude: null,
  longitude: null,
  note: null,
  triggeredAt: at,
  handledAt: null,
  handler: null,
  actor: { id: ACTOR, fullName: 'Actor', avatarUrl: null },
  ...overrides,
});

function setup() {
  const alerts = {
    listAlertTargets: jest.fn().mockResolvedValue([]),
    recordDispatches: jest.fn(),
    listDispatches: jest.fn().mockResolvedValue([dispatch]),
    listPushDeliveries: jest.fn().mockResolvedValue([]),
    acknowledge: jest.fn(),
  };
  const sos = {
    findAuthorized: jest.fn().mockResolvedValue(event()),
    listAuthorizedRecipientIds: jest.fn().mockResolvedValue([RECIPIENT]),
  };
  const notifications = {
    processSosDispatchFailures: jest.fn().mockResolvedValue([]),
  };
  const realtime = { emitToUser: jest.fn() };
  return {
    alerts,
    sos,
    notifications,
    realtime,
    service: new SosAlertsService(
      alerts as unknown as SosAlertsRepository,
      sos as unknown as SosRepository,
      notifications as unknown as NotificationsService,
      realtime as unknown as RealtimeGateway,
    ),
  };
}

describe('SosAlertsService', () => {
  it('reports actual Push independently from a failed SIM SMS without sending again', async () => {
    const { alerts, sos, service } = setup();
    alerts.listPushDeliveries.mockResolvedValue([
      {
        recipient_user_id: RECIPIENT,
        created_at: at,
        profiles_notifications_recipient_user_idToprofiles: {
          fullName: 'Recipient',
        },
        deliveries: [
          { status: 'failed', lastAttemptAt: at, sentAt: null },
          { status: 'sent', sentAt: at, lastAttemptAt: at },
        ],
      },
    ]);
    const result = await service.listDispatches(RECIPIENT, EVENT);
    expect(result.data[0].status).toBe('failed');
    expect(result.pushDeliveries).toEqual([
      {
        targetUserId: RECIPIENT,
        targetName: 'Recipient',
        status: 'sent',
        attemptedAt: at,
      },
    ]);
    expect(sos.listAuthorizedRecipientIds).toHaveBeenCalledWith(EVENT, ACTOR);
    expect(alerts.listPushDeliveries).toHaveBeenCalledWith(EVENT, [RECIPIENT]);
    expect(alerts.recordDispatches).not.toHaveBeenCalled();
  });
  it('stores a report and pushes the SMS failures it newly found', async () => {
    const { alerts, notifications, service } = setup();
    alerts.recordDispatches.mockResolvedValue({
      outcome: 'recorded',
      dispatches: [dispatch],
      ignored: 1,
      failedSmsDispatchIds: ['d-1'],
    });
    const result = await service.reportDispatches(ACTOR, EVENT, {
      dispatches: [],
    });
    expect(result).toMatchObject({
      ignored: 1,
      data: [{ phone: '+84912345678', target: { sosContactId: 'c-1' } }],
    });
    expect(notifications.processSosDispatchFailures).toHaveBeenCalledWith([
      'd-1',
    ]);
  });

  it('keeps the report even when the failure push fails', async () => {
    const { alerts, notifications, service } = setup();
    alerts.recordDispatches.mockResolvedValue({
      outcome: 'recorded',
      dispatches: [],
      ignored: 0,
      failedSmsDispatchIds: ['d-1'],
    });
    notifications.processSosDispatchFailures.mockRejectedValue(
      new Error('fcm down'),
    );
    await expect(
      service.reportDispatches(ACTOR, EVENT, { dispatches: [] }),
    ).resolves.toMatchObject({ data: [] });
  });

  it('hides a foreign incident when reporting', async () => {
    const { alerts, service } = setup();
    alerts.recordDispatches.mockResolvedValue({ outcome: 'not_found' });
    await expect(
      service.reportDispatches(RECIPIENT, EVENT, { dispatches: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.SOS_EVENT_NOT_FOUND });
  });

  it('masks numbers for recipients but not for the actor', async () => {
    const { service } = setup();
    const forRecipient = await service.listDispatches(RECIPIENT, EVENT);
    expect(forRecipient.data[0]).toMatchObject({
      phone: '********678',
      target: { name: 'Con trai', sosContactId: null },
    });
    const forActor = await service.listDispatches(ACTOR, EVENT);
    expect(forActor.data[0].phone).toBe('+84912345678');
  });

  it('refuses dispatches of an incident the viewer cannot see', async () => {
    const { sos, service } = setup();
    sos.findAuthorized.mockResolvedValue(null);
    await expect(
      service.listDispatches(RECIPIENT, EVENT),
    ).rejects.toMatchObject({ code: ErrorCode.SOS_EVENT_NOT_FOUND });
  });

  it('acknowledges once and tells the actor and the other recipients', async () => {
    const { alerts, realtime, service } = setup();
    const handler = { id: RECIPIENT, fullName: 'Recipient', avatarUrl: null };
    alerts.acknowledge.mockResolvedValue({
      outcome: 'acknowledged',
      event: event({ handler, handledAt: at }),
    });
    const result = await service.acknowledge(RECIPIENT, EVENT);
    expect(result).toMatchObject({ handledBy: handler, handledAt: at });
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      ACTOR,
      'sos.acknowledged',
      expect.objectContaining({ id: EVENT, handledBy: handler }),
    );
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      RECIPIENT,
      'sos.acknowledged',
      expect.any(Object),
    );

    realtime.emitToUser.mockClear();
    alerts.acknowledge.mockResolvedValue({
      outcome: 'unchanged',
      event: event({ handler, handledAt: at }),
    });
    await service.acknowledge(RECIPIENT, EVENT);
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('rejects acknowledging a closed or foreign incident', async () => {
    const { alerts, service } = setup();
    alerts.acknowledge.mockResolvedValue({
      outcome: 'invalid_state',
      currentStatus: 'resolved',
    });
    await expect(service.acknowledge(RECIPIENT, EVENT)).rejects.toMatchObject({
      code: ErrorCode.SOS_INVALID_STATE,
    });
    alerts.acknowledge.mockResolvedValue({ outcome: 'not_found' });
    await expect(service.acknowledge(ACTOR, EVENT)).rejects.toMatchObject({
      code: ErrorCode.SOS_EVENT_NOT_FOUND,
    });
  });
});
