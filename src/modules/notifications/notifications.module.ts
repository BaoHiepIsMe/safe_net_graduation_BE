import { Module } from '@nestjs/common';
import { AgeMilestoneSchedulerService } from './age-milestone-scheduler.service';
import { NotificationRetrySchedulerService } from './notification-retry-scheduler.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsRepository,
    NotificationsService,
    AgeMilestoneSchedulerService,
    NotificationRetrySchedulerService,
  ],
  exports: [NotificationsService, NotificationsRepository],
})
export class NotificationsModule {}
