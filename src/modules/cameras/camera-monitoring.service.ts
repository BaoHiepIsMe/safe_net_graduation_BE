import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationsService } from '../notifications/notifications.service';
import { CamerasService } from './cameras.service';
import { CameraServicesHealthService } from './camera-services-health.service';
import type { LyingAlertDto } from './dto/camera.dto';
import { CameraMonitoringRepository } from './camera-monitoring.repository';

@Injectable()
export class CameraMonitoringService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(CameraMonitoringService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    private readonly repository: CameraMonitoringRepository,
    private readonly cameras: CamerasService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly health: CameraServicesHealthService,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.get<string>('cameras.serviceToken')) return;
    this.timer = setInterval(() => void this.runDue(), 10000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async reportLying(dto: LyingAlertDto) {
    const created = await this.repository.lyingAlert(dto);
    await this.notifications.publishCommitted(created);
  }

  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const { changed, created } = await this.repository.sweep(
        now,
        this.health.silentSince(now.getTime()),
      );
      // One camera.updated per family is enough: clients reload the list.
      const seen = new Set<string>();
      for (const change of changed) {
        if (seen.has(change.familyId)) continue;
        seen.add(change.familyId);
        await this.cameras.broadcast(change.familyId, change.id);
      }
      await this.notifications.publishCommitted(created);
    } catch {
      this.logger.warn('Camera monitoring sweep failed');
    } finally {
      this.running = false;
    }
  }
}
