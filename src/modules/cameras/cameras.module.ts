import { CameraMonitoringRepository } from './camera-monitoring.repository';
import { CameraMonitoringService } from './camera-monitoring.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { Module } from '@nestjs/common';
import { CameraServiceGuard } from '../../common/guards/camera-service.guard';
import { CamerasController } from './cameras.controller';
import {
  CamerasInternalController,
  MediaAuthController,
} from './cameras-internal.controller';
import { CameraServicesHealthModule } from './camera-services-health.module';
import { CamerasRepository } from './cameras.repository';
import { CamerasService } from './cameras.service';

@Module({
  imports: [CameraServicesHealthModule, NotificationsModule],
  controllers: [
    CamerasController,
    CamerasInternalController,
    MediaAuthController,
  ],
  providers: [
    CameraMonitoringRepository,
    CameraMonitoringService,
    CamerasRepository,
    CamerasService,
    CameraServiceGuard,
  ],
  exports: [CamerasRepository, CamerasService],
})
export class CamerasModule {}
