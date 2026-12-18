import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import {
  phoneAppLimitParamSchema,
  upsertPhoneAppLimitSchema,
} from './dto/phone-app-limit.dto';
import type {
  PhoneAppLimitParam,
  UpsertPhoneAppLimitDto,
} from './dto/phone-app-limit.dto';
import { familyMemberParamSchema } from './dto/phone-management.dto';
import type { FamilyMemberParam } from './dto/phone-management.dto';
import { PhoneAppLimitsService } from './phone-app-limits.service';
import {
  phoneAppLimitBodySchema,
  phoneAppLimitListSchema,
  phoneAppLimitSuccessSchema,
} from './phone-app-limits.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('Phone Management')
@Controller()
export class PhoneAppLimitsController {
  constructor(private readonly service: PhoneAppLimitsService) {}

  @Get('families/:familyId/members/:memberId/phone-app-limits')
  @ApiOperation({
    summary: "List a managed child's active per-app limits as manager",
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: phoneAppLimitListSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  listAppLimits(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyMemberParamSchema))
    params: FamilyMemberParam,
  ) {
    return this.service.listAppLimits(
      user.id,
      params.familyId,
      params.memberId,
    );
  }

  @Put('families/:familyId/members/:memberId/phone-app-limits/:appPackage')
  @ApiOperation({
    summary: 'Set (create or replace) the limit for one app as manager',
    description:
      'Persisted policy intent. The child phone pulls it from GET /phone-management/me/app-limits and blocks the app itself.',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiParam({ name: 'appPackage', example: 'com.google.android.youtube' })
  @ApiBody({ schema: phoneAppLimitBodySchema })
  @ApiResponse({ status: 200, schema: phoneAppLimitSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 422, 429, 500)
  upsertAppLimit(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(phoneAppLimitParamSchema))
    params: PhoneAppLimitParam,
    @Body(new ZodValidationPipe(upsertPhoneAppLimitSchema))
    dto: UpsertPhoneAppLimitDto,
  ) {
    return this.service.upsertAppLimit(
      user.id,
      params.familyId,
      params.memberId,
      params.appPackage,
      dto,
    );
  }

  @Delete('families/:familyId/members/:memberId/phone-app-limits/:appPackage')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the limit for one app as manager' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiParam({ name: 'appPackage', example: 'com.google.android.youtube' })
  @ApiResponse({ status: 204 })
  @ApiStandardErrors(400, 401, 403, 404, 429, 500)
  async deactivateAppLimit(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(phoneAppLimitParamSchema))
    params: PhoneAppLimitParam,
  ) {
    await this.service.deactivateAppLimit(
      user.id,
      params.familyId,
      params.memberId,
      params.appPackage,
    );
  }

  @Get('phone-management/me/app-limits')
  @ApiOperation({
    summary: "Active per-app limits for the current child's phone to enforce",
  })
  @ApiResponse({ status: 200, schema: phoneAppLimitListSchema })
  @ApiStandardErrors(401, 429, 500)
  listOwnAppLimits(@CurrentUser() user: AuthUser) {
    return this.service.listOwnAppLimits(user.id);
  }
}
