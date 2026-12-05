import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import {
  AGE_MILESTONE_BATCH_SIZE,
  AGE_MILESTONE_SWEEP_INTERVAL_MS,
} from './notifications.constants';
import { NotificationsService } from './notifications.service';

/**
 * Hourly sweep for 18th-birthday notices. The notification source key makes
 * each notice unique, so a missed hour or a second instance never repeats
 * one.
 */
@Injectable()
export class AgeMilestoneSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AgeMilestoneSchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly notifications: NotificationsService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => void this.runDue(),
      AGE_MILESTONE_SWEEP_INTERVAL_MS,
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
      await this.notifications.processAgeMilestones(
        now,
        AGE_MILESTONE_BATCH_SIZE,
      );
    } catch {
      this.logger.warn('Age milestone sweep failed');
    } finally {
      this.running = false;
    }
  }
}
