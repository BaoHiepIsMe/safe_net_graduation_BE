import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import { CameraServiceGuard } from '../../common/guards/camera-service.guard';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import {
  cameraConnectionSchema,
  cameraDeviceParamSchema,
  cameraHeartbeatSchema,
  lyingAlertSchema,
  mediaAuthSchema,
} from './dto/camera.dto';
import type {
  CameraConnectionDto,
  CameraDeviceParam,
  CameraHeartbeatDto,
  LyingAlertDto,
  MediaAuthDto,
} from './dto/camera.dto';
import { CameraServicesHealthService } from './camera-services-health.service';
import { CameraMonitoringService } from './camera-monitoring.service';
import { CameraMonitoringRepository } from './camera-monitoring.repository';
import { CamerasService } from './cameras.service';
import {
  cameraConnectionBodySchema,
  cameraHeartbeatBodySchema,
  cameraRegistrationListSuccessSchema,
  cameraRegistrationSchema,
} from './cameras.swagger';

/**
 * Called by the SafeNet camera gateway with `CAMERA_SERVICE_TOKEN`, never
 * by the app. No Supabase session; the guard checks the service token.
 */
@Public()
@SkipThrottle()
@UseGuards(CameraServiceGuard)
@ApiBearerAuth('JWT-auth')
@ApiTags('Camera gateway (internal)')
@Controller('internal/cameras')
export class CamerasInternalController {
  constructor(
    private readonly service: CamerasService,
    private readonly health: CameraServicesHealthService,
    private readonly monitoring: CameraMonitoringRepository,
    private readonly alerts: CameraMonitoringService,
  ) {}

  @Post('heartbeat')
  @HttpCode(204)
  @ApiOperation({
    summary: 'The gateway or the fall AI says it runs, and what it measured',
  })
  @ApiBody({ schema: cameraHeartbeatBodySchema })
  @ApiResponse({ status: 204 })
  @ApiStandardErrors(400, 401, 503)
  heartbeat(
    @Body(new ZodValidationPipe(cameraHeartbeatSchema))
    dto: CameraHeartbeatDto,
  ) {
    this.health.heard(dto);
    if (dto.activeCameraIds)
      return this.monitoring.record(dto.service, dto.activeCameraIds);
  }

  @Post('lying-alerts')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Report 60 seconds of lying inside a configured camera floor area',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['cameraId', 'floorConfigId', 'clientRequestId', 'detectedAt'],
      properties: {
        cameraId: { type: 'string', format: 'uuid' },
        floorConfigId: { type: 'string', format: 'uuid' },
        clientRequestId: { type: 'string', format: 'uuid' },
        detectedAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({ status: 204 })
  @ApiStandardErrors(400, 401, 503)
  lyingAlert(
    @Body(new ZodValidationPipe(lyingAlertSchema)) dto: LyingAlertDto,
  ) {
    return this.alerts.reportLying(dto);
  }

  @Get('registrations')
  @ApiOperation({ summary: 'Device ids the gateway should accept now' })
  @ApiResponse({ status: 200, schema: cameraRegistrationListSuccessSchema })
  @ApiStandardErrors(401, 500, 503)
  listRegistrations() {
    return this.service.listRegistrations();
  }

  @Post('registrations/:deviceId/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'A registered camera came online or went offline' })
  @ApiParam({ name: 'deviceId' })
  @ApiBody({ schema: cameraConnectionBodySchema })
  @ApiResponse({ status: 200, schema: cameraRegistrationSchema })
  @ApiStandardErrors(400, 401, 404, 500, 503)
  reportConnection(
    @Param(new ZodValidationPipe(cameraDeviceParamSchema))
    params: CameraDeviceParam,
    @Body(new ZodValidationPipe(cameraConnectionSchema))
    dto: CameraConnectionDto,
  ) {
    return this.service.reportConnection(params.deviceId, dto);
  }
}

/**
 * MediaMTX HTTP authentication (`authHTTPAddress`). Public on purpose: the
 * media server forwards the caller's own credentials in the body, so 2xx
 * means allowed and 401 denied. Not throttled, since every HLS request of
 * every viewer comes from the media server's one address.
 */
@Public()
@SkipThrottle()
@Controller('internal/media')
export class MediaAuthController {
  constructor(private readonly service: CamerasService) {}

  @Post('auth')
  @HttpCode(204)
  @ApiExcludeEndpoint()
  async authorize(
    @Body(new ZodValidationPipe(mediaAuthSchema)) dto: MediaAuthDto,
  ) {
    await this.service.authorizeMedia(dto);
  }
}
