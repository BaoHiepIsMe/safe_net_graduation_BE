import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PhoneAppLimitsController } from './phone-app-limits.controller';
import { PhoneAppLimitsService } from './phone-app-limits.service';
import { PhoneTimeController } from './phone-time.controller';
import { PhoneTimeService } from './phone-time.service';
import { PhoneTimeRepository } from './phone-time.repository';
import { PhoneManagementController } from './phone-management.controller';
import { PhoneManagementRepository } from './phone-management.repository';
import { PhoneManagementService } from './phone-management.service';

@Module({
  imports: [NotificationsModule],
  controllers: [
    PhoneManagementController,
    PhoneTimeController,
    PhoneAppLimitsController,
  ],
  providers: [
    PhoneManagementRepository,
    PhoneManagementService,
    PhoneTimeService,
    PhoneTimeRepository,
    PhoneAppLimitsService,
  ],
  exports: [PhoneManagementRepository, PhoneManagementService],
})
export class PhoneManagementModule {}
