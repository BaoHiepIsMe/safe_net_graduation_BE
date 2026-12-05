import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import { reportSimBalanceSchema } from './dto/sim-balance.dto';
import type { ReportSimBalanceDto } from './dto/sim-balance.dto';
import { SimBalanceService } from './sim-balance.service';
import {
  reportSimBalanceBodySchema,
  simBalanceCheckSuccessSchema,
} from './sim-balance.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('SOS / Emergency')
@Controller('sim-balance')
export class SimBalanceController {
  constructor(private readonly service: SimBalanceService) {}

  @Post('checks')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Report the morning prepaid SIM balance check of this phone',
  })
  @ApiBody({ schema: reportSimBalanceBodySchema })
  @ApiResponse({ status: 200, schema: simBalanceCheckSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  report(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(reportSimBalanceSchema))
    dto: ReportSimBalanceDto,
  ) {
    return this.service.report(user.id, dto);
  }
}
