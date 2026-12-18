import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import {
  fallEventParamSchema,
  fallFamilyParamSchema,
  fallListQuerySchema,
  fallSummaryQuerySchema,
  reportFallSchema,
  reviewFallSchema,
} from './dto/fall-event.dto';
import type {
  FallEventParam,
  FallFamilyParam,
  FallListQueryDto,
  FallSummaryQueryDto,
  ReportFallDto,
  ReviewFallDto,
} from './dto/fall-event.dto';
import { FallEventsService } from './fall-events.service';
import {
  fallEventListSuccessSchema,
  fallEventSuccessSchema,
  fallReportSuccessSchema,
  fallSummarySuccessSchema,
  reportFallBodySchema,
  reviewFallBodySchema,
} from './fall-events.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('Fall events')
@Controller()
export class FallEventsController {
  constructor(private readonly service: FallEventsService) {}

  @Post('fall-events')
  @ApiOperation({
    summary: 'Report a fall the phone detected, once its countdown ended',
  })
  @ApiBody({ schema: reportFallBodySchema })
  @ApiResponse({ status: 201, schema: fallReportSuccessSchema })
  @ApiStandardErrors(400, 401, 429, 500)
  report(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(reportFallSchema)) dto: ReportFallDto,
  ) {
    return this.service.report(user.id, dto);
  }

  @Get('families/:familyId/fall-events')
  @ApiOperation({
    summary: 'Falls of the members the caller cares for, and their own',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiQuery({ name: 'memberId', required: false })
  @ApiQuery({
    name: 'open',
    required: false,
    enum: ['true', 'false'],
    description: 'true: only falls still needing a check (detected, sos_sent)',
  })
  @ApiQuery({
    name: 'since',
    required: false,
    description: 'ISO time with offset; falls detected at or after it',
  })
  @ApiQuery({
    name: 'until',
    required: false,
    description: 'ISO time with offset; falls detected before it',
  })
  @ApiQuery({ name: 'limit', required: false, minimum: 1, maximum: 100 })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiResponse({ status: 200, schema: fallEventListSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  list(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(fallFamilyParamSchema))
    params: FallFamilyParam,
    @Query(new ZodValidationPipe(fallListQuerySchema)) query: FallListQueryDto,
  ) {
    return this.service.list(user.id, params.familyId, query);
  }

  // Declared before ':fallEventId' so "summary" is not read as an id.
  @Get('families/:familyId/fall-events/summary')
  @ApiOperation({
    summary: 'How many falls the list shows over a period, per status',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiQuery({ name: 'memberId', required: false })
  @ApiQuery({ name: 'since', required: false })
  @ApiQuery({ name: 'until', required: false })
  @ApiResponse({ status: 200, schema: fallSummarySuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  summary(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(fallFamilyParamSchema))
    params: FallFamilyParam,
    @Query(new ZodValidationPipe(fallSummaryQuerySchema))
    query: FallSummaryQueryDto,
  ) {
    return this.service.summary(user.id, params.familyId, query);
  }

  @Get('families/:familyId/fall-events/:fallEventId')
  @ApiOperation({ summary: 'One fall the caller may see' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'fallEventId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: fallEventSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 429, 500)
  detail(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(fallEventParamSchema)) params: FallEventParam,
  ) {
    return this.service.detail(user.id, params.familyId, params.fallEventId);
  }

  @Patch('families/:familyId/fall-events/:fallEventId')
  @ApiOperation({
    summary: 'A care manager marks a fall handled or a false alarm',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'fallEventId', format: 'uuid' })
  @ApiBody({ schema: reviewFallBodySchema })
  @ApiResponse({ status: 200, schema: fallEventSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  review(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(fallEventParamSchema)) params: FallEventParam,
    @Body(new ZodValidationPipe(reviewFallSchema)) dto: ReviewFallDto,
  ) {
    return this.service.review(
      user.id,
      params.familyId,
      params.fallEventId,
      dto,
    );
  }
}
