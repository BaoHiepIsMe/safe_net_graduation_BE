import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  dobChangeRequestParamSchema,
  emptyDobDecisionSchema,
  rejectDobDecisionSchema,
} from './dob-change.dto';
import type { DobChangeRequestParam } from './dob-change.dto';
import { DobChangeService } from './dob-change.service';
import {
  ApiDecideDobChangeRequest,
  ApiGetDobChangeRequest,
} from './dob-change.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('Auth & Profiles')
@Controller('profiles/dob-change-requests')
export class DobChangeController {
  constructor(private readonly dobChange: DobChangeService) {}

  @Get(':requestId')
  @ApiGetDobChangeRequest()
  get(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(dobChangeRequestParamSchema))
    params: DobChangeRequestParam,
  ) {
    return this.dobChange.get(user.id, params.requestId);
  }

  @Post(':requestId/approve')
  @HttpCode(200)
  @ApiDecideDobChangeRequest(true)
  approve(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(dobChangeRequestParamSchema))
    params: DobChangeRequestParam,
    @Body(new ZodValidationPipe(emptyDobDecisionSchema)) _body: object,
  ) {
    return this.dobChange.decide(user.id, params.requestId, true);
  }

  @Post(':requestId/reject')
  @HttpCode(200)
  @ApiDecideDobChangeRequest(false)
  reject(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(dobChangeRequestParamSchema))
    params: DobChangeRequestParam,
    @Body(new ZodValidationPipe(rejectDobDecisionSchema))
    body: { reason?: string },
  ) {
    return this.dobChange.decide(
      user.id,
      params.requestId,
      false,
      new Date(),
      body.reason,
    );
  }
}
