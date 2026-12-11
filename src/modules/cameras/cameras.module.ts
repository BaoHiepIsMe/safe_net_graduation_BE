import { Module } from '@nestjs/common';
import { CameraServiceGuard } from '../../common/guards/camera-service.guard';
import { CamerasController } from './cameras.controller';
import {
  CamerasInternalController,
  MediaAuthController,
} from './cameras-internal.controller';
import { CamerasRepository } from './cameras.repository';
import { CamerasService } from './cameras.service';

@Module({
  controllers: [
    CamerasController,
    CamerasInternalController,
    MediaAuthController,
  ],
  providers: [CamerasRepository, CamerasService, CameraServiceGuard],
  exports: [CamerasRepository, CamerasService],
})
export class CamerasModule {}
