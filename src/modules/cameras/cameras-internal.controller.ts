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
  mediaAuthSchema,
} from './dto/camera.dto';
import type {
  CameraConnectionDto,
  CameraDeviceParam,
  MediaAuthDto,
} from './dto/camera.dto';
import { CamerasService } from './cameras.service';
import {
  cameraConnectionBodySchema,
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
  constructor(private readonly service: CamerasService) {}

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
