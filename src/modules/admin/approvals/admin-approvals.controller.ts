import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import {
  ApiZodBody,
  ApiZodQuery,
  refSchema,
  zod,
} from '../../../common/swagger/zod-body';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';
import { RestrictionNoticesService } from '../security/restriction-notices.service';
import {
  AdminApprovalsService,
  approvalsQuery,
  decisionBody,
} from './admin-approvals.service';

const approvalRef = zod(refSchema('DX'));

@ApiTags('Admin: approvals')
@Controller('admin/approvals')
export class AdminApprovalsController {
  constructor(
    private readonly approvals: AdminApprovalsService,
    private readonly notices: RestrictionNoticesService,
  ) {}

  @AdminRoute('approvals.read')
  @Get()
  @ApiOperation({
    summary: 'Đề xuất: Super Admin thấy tất cả, còn lại của mình',
  })
  @ApiZodQuery(approvalsQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(approvalsQuery)) query: z.infer<typeof approvalsQuery>,
  ) {
    return this.approvals.list(actor, query);
  }

  @AdminRoute('approvals.read')
  @Get(':ref')
  @ApiOperation({ summary: 'Nội dung bất biến và các quyết định' })
  read(@Actor() actor: AdminActor, @Param('ref', approvalRef) ref: string) {
    return this.approvals.read(actor, ref);
  }

  @AdminRoute('approvals.decide', { stepUp: true })
  @Post(':ref/decision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Duyệt hoặc từ chối; lượt duyệt cuối áp dụng ngay' })
  @ApiZodBody(decisionBody)
  async decide(
    @Actor() actor: AdminActor,
    @Param('ref', approvalRef) ref: string,
    @Body(zod(decisionBody)) dto: z.infer<typeof decisionBody>,
  ) {
    const result = await this.approvals.decide(actor, ref, dto);
    // Applied already: when this fails the worker tells the user later.
    if (result.status === 'applied') {
      void this.notices.send().catch(() => undefined);
    }
    return result;
  }

  @AdminRoute('approvals.read')
  @Post(':ref/withdraw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Người đề xuất rút lại đề xuất đang chờ' })
  withdraw(@Actor() actor: AdminActor, @Param('ref', approvalRef) ref: string) {
    return this.approvals.withdraw(actor, ref);
  }
}
