import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { AdminRestrictionsService } from './admin-restrictions.service';
import {
  assignIncidentBody,
  incidentNoteBody,
  incidentsQuery,
  type IncidentsQuery,
  incidentStatusBody,
  linkAccountBody,
  openIncidentBody,
  proposeLiftBody,
  type ProposeLiftDto,
  proposeRestrictionBody,
  type ProposeRestrictionDto,
  restrictionsQuery,
} from './admin-security.schemas';
import { AdminSecurityService } from './admin-security.service';

const incidentRef = zod(refSchema('SC'));
const restrictionRef = zod(refSchema('HC'));

@ApiTags('Admin: security')
@Controller('admin/security')
export class AdminSecurityController {
  constructor(private readonly security: AdminSecurityService) {}

  @AdminRoute('security.read_summary')
  @Get('summary')
  @ApiOperation({ summary: 'Tín hiệu kỹ thuật, chỉ tổng số' })
  summary(@Actor() actor: AdminActor) {
    return this.security.summary(actor);
  }

  @AdminRoute('security.read_assigned')
  @Get('incidents')
  @ApiOperation({ summary: 'Vụ việc được giao' })
  @ApiZodQuery(incidentsQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(incidentsQuery)) query: IncidentsQuery,
  ) {
    return this.security.list(actor, query);
  }

  @AdminRoute('security.assign')
  @Get('incidents/queue')
  @ApiOperation({ summary: 'Hàng đợi theo mã và tải công việc' })
  @ApiZodQuery(incidentsQuery)
  queue(
    @Actor() actor: AdminActor,
    @Query(zod(incidentsQuery)) query: IncidentsQuery,
  ) {
    return this.security.queue(actor, query);
  }

  @AdminRoute('security.handle')
  @Post('incidents')
  @ApiOperation({ summary: 'Mở vụ việc từ tín hiệu, chưa gắn tài khoản' })
  @ApiZodBody(openIncidentBody)
  open(
    @Actor() actor: AdminActor,
    @Body(zod(openIncidentBody)) dto: z.infer<typeof openIncidentBody>,
  ) {
    return this.security.open(actor, dto);
  }

  @AdminRoute('security.read_assigned')
  @Get('incidents/:ref')
  @ApiOperation({ summary: 'Tóm tắt, ghi chú, lịch sử và hạn chế liên quan' })
  read(@Actor() actor: AdminActor, @Param('ref', incidentRef) ref: string) {
    return this.security.read(actor, ref);
  }

  @AdminRoute('security.handle')
  @Patch('incidents/:ref')
  @ApiOperation({ summary: 'Chuyển trạng thái vụ việc' })
  @ApiZodBody(incidentStatusBody)
  setStatus(
    @Actor() actor: AdminActor,
    @Param('ref', incidentRef) ref: string,
    @Body(zod(incidentStatusBody)) dto: z.infer<typeof incidentStatusBody>,
  ) {
    return this.security.setStatus(actor, ref, dto.from, dto.status);
  }

  @AdminRoute('security.handle')
  @Post('incidents/:ref/notes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ghi chú nội bộ' })
  @ApiZodBody(incidentNoteBody)
  addNote(
    @Actor() actor: AdminActor,
    @Param('ref', incidentRef) ref: string,
    @Body(zod(incidentNoteBody)) dto: z.infer<typeof incidentNoteBody>,
  ) {
    return this.security.addNote(actor, ref, dto.body);
  }

  @AdminRoute('security.handle')
  @Post('incidents/:ref/account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Gắn tài khoản bị báo cáo, chỉ trong số người đã tiếp xúc',
  })
  linkAccount(
    @Actor() actor: AdminActor,
    @Param('ref', incidentRef) ref: string,
    @Body(zod(linkAccountBody)) dto: z.infer<typeof linkAccountBody>,
  ) {
    return this.security.linkAccount(actor, ref, dto);
  }

  @AdminRoute('security.assign')
  @Post('incidents/:ref/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Giao lại; người cũ mất quyền ngay' })
  @ApiZodBody(assignIncidentBody)
  assign(
    @Actor() actor: AdminActor,
    @Param('ref', incidentRef) ref: string,
    @Body(zod(assignIncidentBody)) dto: z.infer<typeof assignIncidentBody>,
  ) {
    return this.security.assign(actor, ref, dto);
  }

  @AdminRoute('sessions.revoke', { stepUp: true })
  @Post('incidents/:ref/revoke-sessions')
  @ApiOperation({
    summary: 'Luôn từ chối: chưa chứng minh được an toàn, xem tài liệu',
  })
  revokeSessions(
    @Actor() actor: AdminActor,
    @Param('ref', incidentRef) ref: string,
  ) {
    return this.security.refuseSessionRevocation(actor, ref);
  }
}

@ApiTags('Admin: restrictions')
@Controller('admin/restrictions')
export class AdminRestrictionsController {
  constructor(private readonly restrictions: AdminRestrictionsService) {}

  @AdminRoute('restrictions.read')
  @Get()
  @ApiOperation({ summary: 'Hạn chế theo mã, mức và thời hạn' })
  @ApiZodQuery(restrictionsQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(restrictionsQuery)) query: z.infer<typeof restrictionsQuery>,
  ) {
    return this.restrictions.list(actor, query);
  }

  @AdminRoute('restrictions.read')
  @Get(':ref')
  @ApiOperation({ summary: 'Một hạn chế' })
  read(@Actor() actor: AdminActor, @Param('ref', restrictionRef) ref: string) {
    return this.restrictions.read(actor, ref);
  }

  @AdminRoute('restrictions.propose', { stepUp: true })
  @Post()
  @ApiOperation({ summary: 'Đề xuất hạn chế, chờ Super Admin duyệt' })
  propose(
    @Actor() actor: AdminActor,
    @Body(zod(proposeRestrictionBody)) dto: ProposeRestrictionDto,
  ) {
    return this.restrictions.propose(actor, dto);
  }

  @AdminRoute('restrictions.propose', { stepUp: true })
  @Post(':ref/lift')
  @ApiOperation({ summary: 'Đề xuất gỡ sớm, chờ Super Admin duyệt' })
  @ApiZodBody(proposeLiftBody)
  proposeLift(
    @Actor() actor: AdminActor,
    @Param('ref', restrictionRef) ref: string,
    @Body(zod(proposeLiftBody)) dto: ProposeLiftDto,
  ) {
    return this.restrictions.proposeLift(actor, ref, dto);
  }
}
