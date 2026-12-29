import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  AppError,
  ConflictError,
  NotFoundError,
} from '../../common/errors/app.error';
import {
  requestFingerprint,
  verifyFingerprint,
} from '../../common/utils/request-fingerprint';
import { NotificationsService } from '../notifications/notifications.service';
import {
  DAILY_MESSAGE_LIMIT,
  HIGH_PRIORITY,
  OPEN_TICKET_LIMIT,
} from './support-tickets.constants';
import { SupportTicketsRepository } from './support-tickets.repository';
import type {
  CreateTicketDto,
  TicketMessageDto,
} from './support-tickets.schemas';

const DAY_MS = 24 * 60 * 60_000;

/** A user's own support tickets; staff work on them through the admin module. */
@Injectable()
export class SupportTicketsService {
  constructor(
    private readonly repository: SupportTicketsRepository,
    private readonly notifications: NotificationsService,
  ) {}

  list(userId: string, page: number, limit: number) {
    return this.repository.list(userId, (page - 1) * limit, limit);
  }

  async read(userId: string, ref: string) {
    return (await this.repository.find(userId, ref)) ?? this.missing();
  }

  async create(userId: string, dto: CreateTicketDto, now = new Date()) {
    const fingerprint = requestFingerprint({
      category: dto.category,
      description: dto.description,
    });
    const ref = await this.repository.asOnlyWriter(userId, async (tx) => {
      const existing = await tx.supportTicket.findFirst({
        where: { userId, clientRequestId: dto.clientRequestId },
        select: { ref: true, fingerprint: true },
      });
      if (existing) {
        verifyFingerprint(existing.fingerprint, fingerprint);
        return existing.ref;
      }
      const open = await tx.supportTicket.count({
        where: { userId, status: { notIn: ['resolved', 'closed'] } },
      });
      if (open >= OPEN_TICKET_LIMIT) {
        this.tooMany(
          `Bạn đang có ${open} yêu cầu chưa xong. Hãy viết tiếp vào một yêu cầu đó`,
        );
      }
      await this.requireDailyRoom(tx, userId, now);
      const [created] = await tx.$queryRaw<{ id: string; ref: string }[]>`
        INSERT INTO public.support_tickets
          (user_id, account_ref, category, priority, assignee_id,
           client_request_id, fingerprint, created_at, updated_at)
        VALUES (${userId}::uuid, admin.account_ref_of(${userId}::uuid),
          ${dto.category},
          ${HIGH_PRIORITY.includes(dto.category) ? 'high' : 'normal'},
          admin.next_support(), ${dto.clientRequestId}::uuid, ${fingerprint},
          ${now}, ${now})
        RETURNING id, ref`;
      await tx.supportTicketMessage.create({
        data: {
          ticketId: created.id,
          author: 'user',
          body: dto.description,
          clientRequestId: dto.clientRequestId,
          createdAt: now,
        },
        select: { id: true },
      });
      return created.ref;
    });
    return this.read(userId, ref);
  }

  /** A reply also takes a waiting or resolved ticket back into work. */
  async reply(
    userId: string,
    ref: string,
    dto: TicketMessageDto,
    now = new Date(),
  ) {
    await this.repository.asOnlyWriter(userId, async (tx) => {
      const [ticket] = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM public.support_tickets
        WHERE user_id = ${userId}::uuid AND ref = ${ref} FOR UPDATE`;
      if (!ticket) this.missing();
      const sent = await tx.supportTicketMessage.findFirst({
        where: {
          ticketId: ticket.id,
          author: 'user',
          clientRequestId: dto.clientRequestId,
        },
        select: { body: true },
      });
      if (sent) {
        verifyFingerprint(sent.body, dto.body);
        return;
      }
      if (ticket.status === 'closed') {
        throw new ConflictError(
          'Yêu cầu này đã đóng. Hãy tạo yêu cầu mới nếu bạn vẫn cần hỗ trợ',
          ErrorCode.TICKET_CLOSED,
        );
      }
      await this.requireDailyRoom(tx, userId, now);
      await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          author: 'user',
          body: dto.body,
          clientRequestId: dto.clientRequestId,
          createdAt: now,
        },
        select: { id: true },
      });
      const resumed = ['waiting_user', 'resolved'].includes(ticket.status);
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: {
          updatedAt: now,
          ...(resumed && { status: 'in_progress', resolvedAt: null }),
        },
        select: { id: true },
      });
      if (resumed) {
        await tx.adminTicketEvent.create({
          data: {
            ticketId: ticket.id,
            kind: 'status',
            detail: 'in_progress',
            at: now,
          },
          select: { id: true },
        });
      }
    });
    return this.read(userId, ref);
  }

  /** Tells users about staff replies; the worker repeats it until it holds. */
  async notifyReplies(now = new Date()) {
    const since = new Date(now.getTime() - 2 * DAY_MS);
    for (const reply of await this.repository.unnotifiedReplies(since)) {
      const created = await this.repository.notifyReply(reply, now);
      await this.notifications.publishCommitted(created);
    }
  }

  private async requireDailyRoom(
    tx: Parameters<Parameters<SupportTicketsRepository['asOnlyWriter']>[1]>[0],
    userId: string,
    now: Date,
  ) {
    const today = await tx.supportTicketMessage.count({
      where: {
        author: 'user',
        ticket: { userId },
        createdAt: { gt: new Date(now.getTime() - DAY_MS) },
      },
    });
    if (today >= DAILY_MESSAGE_LIMIT) {
      this.tooMany('Bạn đã gửi quá nhiều tin trong ngày. Hãy thử lại sau');
    }
  }

  private missing(): never {
    throw new NotFoundError(
      'Không tìm thấy yêu cầu hỗ trợ',
      ErrorCode.TICKET_NOT_FOUND,
    );
  }

  private tooMany(message: string): never {
    throw new AppError(
      ErrorCode.TICKET_LIMIT,
      message,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
