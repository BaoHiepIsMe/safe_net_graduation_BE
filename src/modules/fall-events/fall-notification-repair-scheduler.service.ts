import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { FALL_NOTIFICATION_REPAIR_INTERVAL_MS } from './fall-events.constants';
import { FallEventsService } from './fall-events.service';

/**
 * Every 30 seconds, stores the fall alerts whose write failed after the fall
 * committed (the report only logs that failure). The notification source
 * key and a per-fall advisory lock keep a second instance from alerting
 * anyone twice.
 */
@Injectable()
export class FallNotificationRepairSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(
    FallNotificationRepairSchedulerService.name,
  );
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly falls: FallEventsService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => void this.runDue(),
      FALL_NOTIFICATION_REPAIR_INTERVAL_MS,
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
      await this.falls.repairMissingNotifications(now);
    } catch {
      this.logger.warn('Fall notification repair sweep failed');
    } finally {
      this.running = false;
    }
  }
}
