import { Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  NotFoundError,
} from '../../common/errors/app.error';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { ReportSosDispatchesDto } from './dto/sos.dto';
import { SosAlertsRepository } from './sos-alerts.repository';
import { SOS_ACKNOWLEDGED_EVENT } from './sos.constants';
import { mapSosDispatch, mapSosEvent } from './sos.mapper';
import { SosRepository } from './sos.repository';

/**
 * SMS and calls from the victim's own SIM (docs/sos-multichannel-alerts-plan.md):
 * who to alert, what the phone reported, and the "Đã nhận" acknowledgement
 * that stops the call rounds.
 */
@Injectable()
export class SosAlertsService {
  private readonly logger = new Logger(SosAlertsService.name);

  constructor(
    private readonly alerts: SosAlertsRepository,
    private readonly sos: SosRepository,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async alertTargets(userId: string) {
    return { data: await this.alerts.listAlertTargets(userId) };
  }

  async reportDispatches(
    userId: string,
    eventId: string,
    dto: ReportSosDispatchesDto,
  ) {
    const result = await this.alerts.recordDispatches(
      userId,
      eventId,
      dto.dispatches,
    );
    if (result.outcome === 'not_found') this.eventNotFound();
    if (result.failedSmsDispatchIds.length > 0) {
      try {
        await this.notifications.processSosDispatchFailures(
          result.failedSmsDispatchIds,
        );
      } catch {
        this.logger.warn('SOS SMS failure notification failed');
      }
    }
    return {
      data: result.dispatches.map((row) => mapSosDispatch(row, true)),
      ignored: result.ignored,
    };
  }

  async listDispatches(userId: string, eventId: string) {
    const event = await this.sos.findAuthorized(userId, eventId);
    if (!event) this.eventNotFound();
    const rows = await this.alerts.listDispatches(eventId);
    const viewerIsActor = event.actorUserId === userId;
    const recipientIds = await this.sos.listAuthorizedRecipientIds(
      event.id,
      event.actorUserId,
    );
    const pushRows = await this.alerts.listPushDeliveries(
      eventId,
      recipientIds,
    );
    return {
      data: rows.map((row) => mapSosDispatch(row, viewerIsActor)),
      pushDeliveries: pushRows.map((row) => ({
        targetUserId: row.recipient_user_id,
        targetName:
          row.profiles_notifications_recipient_user_idToprofiles.fullName,
        // A successful FCM send is acceptance by FCM, never a read receipt.
        status: row.deliveries.some((d) => d.status === 'sent')
          ? 'sent'
          : row.deliveries.some((d) => d.status === 'pending')
            ? 'pending'
            : row.deliveries.length === 0
              ? 'unavailable'
              : 'failed',
        attemptedAt: row.deliveries.reduce((latest, d) => {
          const at = d.sentAt ?? d.lastAttemptAt;
          return at && at > latest ? at : latest;
        }, row.created_at),
      })),
    };
  }

  async acknowledge(userId: string, eventId: string) {
    const result = await this.alerts.acknowledge(userId, eventId);
    if (result.outcome === 'not_found') this.eventNotFound();
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.SOS_INVALID_STATE,
        `Cannot acknowledge a ${result.currentStatus} SOS incident`,
      );
    }
    if (result.outcome === 'acknowledged') {
      await this.emitAcknowledged(result.event);
    }
    return mapSosEvent(result.event, userId);
  }

  /** The actor's phone stops calling; other recipients see who is on it. */
  private async emitAcknowledged(event: {
    id: string;
    actorUserId: string;
    status: string;
    handledAt: Date | null;
    handler: {
      id: string;
      fullName: string | null;
      avatarUrl: string | null;
    } | null;
  }) {
    let recipientUserIds: string[];
    try {
      recipientUserIds = await this.sos.listAuthorizedRecipientIds(
        event.id,
        event.actorUserId,
      );
    } catch {
      this.logger.warn('SOS realtime recipient lookup failed');
      recipientUserIds = [];
    }
    const payload = {
      id: event.id,
      status: event.status,
      handledBy: event.handler,
      handledAt: event.handledAt,
    };
    for (const userId of new Set([event.actorUserId, ...recipientUserIds])) {
      try {
        this.realtime.emitToUser(userId, SOS_ACKNOWLEDGED_EVENT, payload);
      } catch {
        this.logger.warn('SOS realtime delivery failed');
      }
    }
  }

  private eventNotFound(): never {
    throw new NotFoundError(
      'SOS event not found',
      ErrorCode.SOS_EVENT_NOT_FOUND,
    );
  }
}
