import { Injectable } from '@nestjs/common';
import { ACTIVE_STATUS } from '../../common/constants/account-status';
import { ForbiddenError } from '../../common/errors/app.error';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { createOnce } from '../notifications/source-notifications';
import { TICKET_REPLY_NOTICE } from './support-tickets.constants';

/** What the author of a ticket sees: no staff code, note or history. */
export const ownTicketSelect = {
  ref: true,
  category: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class SupportTicketsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, skip: number, take: number) {
    const where = { userId };
    const [data, total] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where,
        select: ownTicketSelect,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return { data, total };
  }

  find(userId: string, ref: string) {
    return this.prisma.supportTicket.findFirst({
      where: { userId, ref },
      select: {
        ...ownTicketSelect,
        messages: {
          select: { id: true, author: true, body: true, createdAt: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
  }

  /** Runs [work] while no other ticket write of this account can. */
  asOnlyWriter<T>(
    userId: string,
    work: (
      tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    ) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM public.profiles
        WHERE id = ${userId}::uuid AND account_status = ${ACTIVE_STATUS}
        FOR NO KEY UPDATE`;
      if (!locked.length) throw new ForbiddenError();
      return work(tx);
    });
  }

  /** Staff replies whose author has not been told yet, oldest first. */
  async unnotifiedReplies(since: Date) {
    return this.prisma.supportTicketMessage.findMany({
      where: { author: 'staff', notifiedAt: null, createdAt: { gt: since } },
      select: { id: true, ticket: { select: { ref: true, userId: true } } },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
  }

  /** The notice names the ticket only; the reply is read in the app. */
  notifyReply(
    reply: { id: string; ticket: { ref: string; userId: string } },
    now: Date,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.supportTicketMessage.updateMany({
        where: { id: reply.id, notifiedAt: null },
        data: { notifiedAt: now },
      });
      if (!count) return [];
      return createOnce(tx, [reply.ticket.userId], {
        familyId: null,
        senderUserId: null,
        type: TICKET_REPLY_NOTICE,
        source: 'support_message',
        sourceId: reply.id,
        title: 'SafeNet đã trả lời yêu cầu hỗ trợ',
        message: `Mở yêu cầu ${reply.ticket.ref} để xem phản hồi.`,
        english: {
          title: 'SafeNet replied to your support request',
          message: `Open request ${reply.ticket.ref} to read the reply.`,
        },
        metadata: { ticketRef: reply.ticket.ref },
      });
    });
  }
}
