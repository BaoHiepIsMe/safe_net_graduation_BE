import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { SOS_NOTIFICATION_REPAIR_INTERVAL_MS } from './sos.constants';
import { SosService } from './sos.service';

/**
 * Every 30 seconds, stores the SOS notifications whose write failed after
 * the incident committed (the trigger only logs that failure). The
 * notification source key and a per-incident advisory lock keep a second
 * instance from alerting anyone twice.
 */
@Injectable()
export class SosNotificationRepairSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(
    SosNotificationRepairSchedulerService.name,
  );
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly sos: SosService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => void this.runDue(),
      SOS_NOTIFICATION_REPAIR_INTERVAL_MS,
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
      await this.sos.repairMissingNotifications(now);
    } catch {
      this.logger.warn('SOS notification repair sweep failed');
    } finally {
      this.running = false;
    }
  }
}
