import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import { PhoneTimeService } from './phone-time.service';
import {
  phoneTimeOverviewSchema,
  phoneTimeSuccessSchema,
} from './phone-time.swagger';

export const phoneTimeRequestSchema = z
  .object({ clientRequestId: z.string().uuid() })
  .strict();
export const phoneTimeDecisionSchema = z
  .object({
    approve: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
const idSchema = z.object({ id: z.string().uuid() }).strict();

@ApiBearerAuth('JWT-auth')
@ApiTags('Phone Management')
@Controller('phone-management')
export class PhoneTimeController {
  constructor(private readonly service: PhoneTimeService) {}
  @Get('me/time-requests')
  @ApiOperation({
    summary:
      'Own current-day extra-time requests; only minors with an active daily limit can request',
  })
  @ApiResponse({ status: 200, schema: phoneTimeOverviewSchema })
  @ApiStandardErrors(401, 429, 500)
  status(@CurrentUser() user: AuthUser) {
    return this.service.status(user.id);
  }
  @Post('me/time-requests')
  @ApiOperation({
    summary:
      'Request 15 minutes from managers of the strictest active family rule; valid today only',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['clientRequestId'],
      additionalProperties: false,
      properties: { clientRequestId: { type: 'string', format: 'uuid' } },
    },
  })
  @ApiResponse({
    status: 201,
    schema: phoneTimeSuccessSchema,
    description:
      'Persisted request; one pending request per user/day; same key reuses the request',
  })
  @ApiStandardErrors(400, 401, 403, 409, 429, 500)
  request(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(phoneTimeRequestSchema))
    body: z.infer<typeof phoneTimeRequestSchema>,
  ) {
    return this.service.request(user.id, body.clientRequestId);
  }
  @Get('time-requests/:id')
  @ApiOperation({
    summary:
      'Read an extra-time request as requester or currently authorized child manager',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: 200,
    schema: phoneTimeSuccessSchema,
    description:
      'Request display fields, decision, expiry and fresh canDecide permission',
  })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  get(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(idSchema)) p: { id: string },
  ) {
    return this.service.get(user.id, p.id);
  }
  @Post('time-requests/:id/decide')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Current authorized manager approves/rejects once; approval never changes bedtime or another family’s rule',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['approve'],
      additionalProperties: false,
      properties: {
        approve: { type: 'boolean' },
        reason: { type: 'string', maxLength: 500 },
      },
    },
  })
  @ApiResponse({
    status: 200,
    schema: phoneTimeSuccessSchema,
    description:
      'Decided request; 15 minutes added for this member’s family policy until Vietnamese midnight',
  })
  @ApiStandardErrors(400, 401, 404, 409, 429, 500)
  decide(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(idSchema)) p: { id: string },
    @Body(new ZodValidationPipe(phoneTimeDecisionSchema))
    body: z.infer<typeof phoneTimeDecisionSchema>,
  ) {
    return this.service.decide(user.id, p.id, body.approve, body.reason);
  }
}
