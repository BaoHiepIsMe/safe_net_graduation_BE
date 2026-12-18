import { Body, Controller, Param, Post, Put, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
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
  cameraFallParamSchema,
  cameraFallSchema,
  cameraFallSnapshotParamSchema,
  cameraFallSnapshotSchema,
} from './dto/fall-event.dto';
import type {
  CameraFallDto,
  CameraFallParam,
  CameraFallSnapshotDto,
  CameraFallSnapshotParam,
} from './dto/fall-event.dto';
import { FallEventsService } from './fall-events.service';
import {
  cameraFallBodySchema,
  cameraFallSnapshotBodySchema,
  fallEventSuccessSchema,
} from './fall-events.swagger';

/** Called by the camera AI worker with `CAMERA_SERVICE_TOKEN`. */
@Public()
@SkipThrottle()
@UseGuards(CameraServiceGuard)
@ApiBearerAuth('JWT-auth')
@ApiTags('Camera gateway (internal)')
@Controller('internal/cameras')
export class FallEventsInternalController {
  constructor(private readonly service: FallEventsService) {}

  @Post(':cameraId/fall-events')
  @ApiOperation({ summary: 'The camera AI reports a fall it saw' })
  @ApiParam({ name: 'cameraId', format: 'uuid' })
  @ApiBody({ schema: cameraFallBodySchema })
  @ApiResponse({ status: 201, schema: fallEventSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 422, 500, 503)
  report(
    @Param(new ZodValidationPipe(cameraFallParamSchema))
    params: CameraFallParam,
    @Body(new ZodValidationPipe(cameraFallSchema)) dto: CameraFallDto,
  ) {
    return this.service.reportFromCamera(params.cameraId, dto);
  }

  @Put(':cameraId/fall-events/:fallEventId/snapshot')
  @ApiOperation({
    summary: 'The camera AI attaches the frame it saw to a fall it reported',
  })
  @ApiParam({ name: 'cameraId', format: 'uuid' })
  @ApiParam({ name: 'fallEventId', format: 'uuid' })
  @ApiBody({ schema: cameraFallSnapshotBodySchema })
  @ApiResponse({ status: 200, schema: fallEventSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 500, 503)
  attachSnapshot(
    @Param(new ZodValidationPipe(cameraFallSnapshotParamSchema))
    params: CameraFallSnapshotParam,
    @Body(new ZodValidationPipe(cameraFallSnapshotSchema))
    dto: CameraFallSnapshotDto,
  ) {
    return this.service.attachCameraSnapshot(
      params.cameraId,
      params.fallEventId,
      dto,
    );
  }
}
