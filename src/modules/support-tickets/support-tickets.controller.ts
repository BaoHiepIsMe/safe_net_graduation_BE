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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  ApiZodBody,
  ApiZodQuery,
  paged,
  pageQuery,
  refSchema,
  zod,
} from '../../common/swagger/zod-body';
import {
  type CreateTicketDto,
  createTicketSchema,
  type TicketMessageDto,
  ticketMessageSchema,
} from './support-tickets.schemas';
import { SupportTicketsService } from './support-tickets.service';

const listQuery = z.strictObject(pageQuery);
const ticketRef = refSchema('HT');
const WRITES = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Support tickets')
@ApiBearerAuth('JWT-auth')
@Controller('me/tickets')
export class SupportTicketsController {
  constructor(private readonly tickets: SupportTicketsService) {}

  @Get()
  @ApiOperation({ summary: 'Các yêu cầu hỗ trợ của chính mình' })
  @ApiZodQuery(listQuery)
  async list(
    @CurrentUser('id') userId: string,
    @Query(zod(listQuery)) query: z.infer<typeof listQuery>,
  ) {
    const { data, total } = await this.tickets.list(
      userId,
      query.page,
      query.limit,
    );
    return paged(data, total, query);
  }

  @Post()
  @Throttle(WRITES)
  @ApiOperation({ summary: 'Tạo yêu cầu, khiếu nại hoặc báo cáo' })
  @ApiZodBody(createTicketSchema)
  create(
    @CurrentUser('id') userId: string,
    @Body(zod(createTicketSchema)) dto: CreateTicketDto,
  ) {
    return this.tickets.create(userId, dto);
  }

  @Get(':ref')
  @ApiOperation({ summary: 'Một yêu cầu của chính mình và hội thoại' })
  read(
    @CurrentUser('id') userId: string,
    @Param('ref', zod(ticketRef)) ref: string,
  ) {
    return this.tickets.read(userId, ref);
  }

  @Post(':ref/messages')
  @HttpCode(HttpStatus.OK)
  @Throttle(WRITES)
  @ApiOperation({ summary: 'Viết tiếp vào yêu cầu của mình' })
  @ApiZodBody(ticketMessageSchema)
  reply(
    @CurrentUser('id') userId: string,
    @Param('ref', zod(ticketRef)) ref: string,
    @Body(zod(ticketMessageSchema)) dto: TicketMessageDto,
  ) {
    return this.tickets.reply(userId, ref, dto);
  }
}
