import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import {
  GEOFENCE_ENTERED_EVENT,
  GEOFENCE_EXITED_EVENT,
} from './geofences.constants';
import {
  CommittedLocationForGeofences,
  GeofencesRepository,
} from './geofences.repository';

@Injectable()
export class GeofenceEvaluationService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(GeofenceEvaluationService.name);

  constructor(
    private readonly repository: GeofencesRepository,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
  ) {}

  async evaluateCommittedLocation(location: CommittedLocationForGeofences) {
    const transitions =
      await this.repository.evaluateCommittedLocation(location);
    return this.publishCommittedTransitions(transitions);
  }

  async publishCommittedTransitions(
    transitions: Awaited<
      ReturnType<GeofencesRepository['evaluateCommittedLocation']>
    >,
  ) {
    for (const transition of transitions) {
      try {
        await this.deliverNotification(transition.id);
      } catch {
        this.logger.warn('Geofence notification persistence failed');
      }
      const eventName =
        transition.eventType === 'enter'
          ? GEOFENCE_ENTERED_EVENT
          : GEOFENCE_EXITED_EVENT;
      const payload = {
        id: transition.id,
        familyId: transition.familyId,
        geofence: {
          id: transition.geofenceId,
          name: transition.geofenceName,
        },
        memberId: transition.memberId,
        transition: transition.eventType,
        location: {
          latitude: transition.latitude,
          longitude: transition.longitude,
        },
        occurredAt: transition.occurredAt,
      };
      transition.recipientUserIds.forEach((userId) => {
        try {
          this.realtime.emitToUser(userId, eventName, payload);
        } catch {
          this.logger.warn('Geofence realtime delivery failed after commit');
        }
      });
    }
    return transitions;
  }
  private timer?: NodeJS.Timeout;
  private running = false;
  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.repairNotifications(), 30_000);
    this.timer.unref();
  }
  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }
  private async deliverNotification(id: string) {
    await this.notifications.processGeofenceEvent(id);
    await this.repository.completeNotificationJob(id);
  }
  async repairNotifications() {
    if (this.running) return;
    this.running = true;
    try {
      for (const job of await this.repository.claimNotificationJobs()) {
        try {
          await this.deliverNotification(job.id);
        } catch {
          this.logger.warn('Geofence notification remains pending');
        }
      }
    } catch {
      this.logger.warn('Geofence notification sweep failed');
    } finally {
      this.running = false;
    }
  }
}
