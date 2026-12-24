import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import {
  NOTIFICATION_RETRY_BATCH_SIZE,
  NOTIFICATION_RETRY_SWEEP_INTERVAL_MS,
} from './notifications.constants';
import { NotificationsService } from './notifications.service';

/**
 * Every 30 seconds, sends the pushes whose FCM attempt failed and whose
 * backoff is over. Rows are claimed with `FOR UPDATE SKIP LOCKED` plus a
 * lease, so a second instance never sends the same delivery.
 */
@Injectable()
export class NotificationRetrySchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(NotificationRetrySchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly notifications: NotificationsService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => void this.runDue(),
      NOTIFICATION_RETRY_SWEEP_INTERVAL_MS,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      // A full batch means more may be due: keep going, bounded.
      for (let round = 0; round < 5; round++) {
        const claimed = await this.notifications.retryDueDeliveries(
          round === 0 ? now : new Date(),
          NOTIFICATION_RETRY_BATCH_SIZE,
        );
        if (claimed < NOTIFICATION_RETRY_BATCH_SIZE) break;
      }
    } catch {
      this.logger.warn('Notification retry sweep failed');
    } finally {
      this.running = false;
    }
  }
}
