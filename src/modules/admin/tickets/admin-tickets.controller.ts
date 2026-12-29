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
import {
  assignBody,
  type AssignDto,
  noteBody,
  queueQuery,
  type QueueQuery,
  replyBody,
  type ReplyDto,
  ticketsQuery,
  type TicketsQuery,
  updateTicketBody,
  type UpdateTicketDto,
} from './admin-tickets.schemas';
import {
  escalateBody,
  type EscalateDto,
} from '../security/admin-security.schemas';
import { AdminSecurityService } from '../security/admin-security.service';
import { AdminTicketsService } from './admin-tickets.service';

const ticketRef = zod(refSchema('HT'));

@ApiTags('Admin: tickets')
@Controller('admin/tickets')
export class AdminTicketsController {
  constructor(
    private readonly tickets: AdminTicketsService,
    private readonly security: AdminSecurityService,
  ) {}

  @AdminRoute('tickets.read_assigned')
  @Get()
  @ApiOperation({ summary: 'Yêu cầu được giao cho nhân viên' })
  @ApiZodQuery(ticketsQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(ticketsQuery)) query: TicketsQuery,
  ) {
    return this.tickets.list(actor, query);
  }

  @AdminRoute('tickets.read_queue')
  @Get('queue')
  @ApiOperation({
    summary: 'Hàng đợi theo mã và tải công việc, không nội dung',
  })
  @ApiZodQuery(queueQuery)
  queue(@Actor() actor: AdminActor, @Query(zod(queueQuery)) query: QueueQuery) {
    return this.tickets.queue(actor, query);
  }

  @AdminRoute('tickets.read_assigned')
  @Get(':ref')
  @ApiOperation({ summary: 'Hội thoại, ghi chú nội bộ và lịch sử' })
  read(@Actor() actor: AdminActor, @Param('ref', ticketRef) ref: string) {
    return this.tickets.read(actor, ref);
  }

  @AdminRoute('tickets.assign')
  @Post(':ref/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Giao lại; người cũ mất quyền ngay' })
  @ApiZodBody(assignBody)
  assign(
    @Actor() actor: AdminActor,
    @Param('ref', ticketRef) ref: string,
    @Body(zod(assignBody)) dto: AssignDto,
  ) {
    return this.tickets.assign(actor, ref, dto);
  }

  @AdminRoute('tickets.reply')
  @Post(':ref/replies')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Trả lời người dùng trong ứng dụng' })
  @ApiZodBody(replyBody)
  reply(
    @Actor() actor: AdminActor,
    @Param('ref', ticketRef) ref: string,
    @Body(zod(replyBody)) dto: ReplyDto,
  ) {
    return this.tickets.reply(actor, ref, dto);
  }

  @AdminRoute('tickets.reply')
  @Post(':ref/notes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ghi chú nội bộ, người dùng không thấy' })
  @ApiZodBody(noteBody)
  addNote(
    @Actor() actor: AdminActor,
    @Param('ref', ticketRef) ref: string,
    @Body(zod(noteBody)) dto: z.infer<typeof noteBody>,
  ) {
    return this.tickets.addNote(actor, ref, dto.body);
  }

  @AdminRoute('tickets.escalate')
  @Post(':ref/escalate')
  @ApiOperation({
    summary: 'Chuyển bộ phận bảo mật kèm tóm tắt; hội thoại không đi cùng',
  })
  @ApiZodBody(escalateBody)
  escalate(
    @Actor() actor: AdminActor,
    @Param('ref', ticketRef) ref: string,
    @Body(zod(escalateBody)) dto: EscalateDto,
  ) {
    return this.security.escalate(actor, ref, dto);
  }

  @AdminRoute('tickets.reply')
  @Patch(':ref')
  @ApiOperation({ summary: 'Đổi trạng thái hoặc mức ưu tiên' })
  @ApiZodBody(updateTicketBody)
  update(
    @Actor() actor: AdminActor,
    @Param('ref', ticketRef) ref: string,
    @Body(zod(updateTicketBody)) dto: UpdateTicketDto,
  ) {
    return this.tickets.update(actor, ref, dto);
  }
}
