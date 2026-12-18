import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { SosAlertsRepository } from './sos-alerts.repository';
import { SosAlertsService } from './sos-alerts.service';
import { SosNotificationRepairSchedulerService } from './sos-notification-repair-scheduler.service';
import { SosController } from './sos.controller';
import { SosRepository } from './sos.repository';
import { SosService } from './sos.service';

@Module({
  imports: [NotificationsModule],
  controllers: [SosController],
  providers: [
    SosRepository,
    SosService,
    SosAlertsRepository,
    SosAlertsService,
    SosNotificationRepairSchedulerService,
  ],
  exports: [SosService, SosRepository],
})
export class SosModule {}
