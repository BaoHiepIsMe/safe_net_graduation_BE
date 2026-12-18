import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CameraServiceGuard } from '../../common/guards/camera-service.guard';
import { FallEventsController } from './fall-events.controller';
import { FallEventsInternalController } from './fall-events-internal.controller';
import { FallEventsRepository } from './fall-events.repository';
import { FallEventsService } from './fall-events.service';
import { FallNotificationRepairSchedulerService } from './fall-notification-repair-scheduler.service';

@Module({
  imports: [FamiliesModule, NotificationsModule],
  controllers: [FallEventsController, FallEventsInternalController],
  providers: [
    FallEventsRepository,
    FallEventsService,
    FallNotificationRepairSchedulerService,
    CameraServiceGuard,
  ],
})
export class FallEventsModule {}
