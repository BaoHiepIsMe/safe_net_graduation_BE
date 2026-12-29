import { Module } from '@nestjs/common';
import { CameraServicesHealthService } from './camera-services-health.service';

/** Apart from CamerasModule, so the staff portal gets totals and no camera. */
@Module({
  providers: [CameraServicesHealthService],
  exports: [CameraServicesHealthService],
})
export class CameraServicesHealthModule {}
