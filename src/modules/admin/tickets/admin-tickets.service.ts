import { Injectable } from '@nestjs/common';
import { ErrorCode } from '../../../common/constants/error-codes';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../../common/errors/app.error';
import { paged } from '../../../common/swagger/zod-body';
import { verifyFingerprint } from '../../../common/utils/request-fingerprint';
import { Prisma } from '../../../generated/prisma/client';
import type { TicketStatus } from '../../support-tickets/support-tickets.constants';
import { SupportTicketsService } from '../../support-tickets/support-tickets.service';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import type { AdminActor } from '../core/admin-route.decorator';
import type {
  AssignDto,
  QueueQuery,
  ReplyDto,
  TicketsQuery,
  UpdateTicketDto,
} from './admin-tickets.schemas';

/** Where staff may take a ticket. Closing it is final. */
const NEXT_STATUSES: Record<TicketStatus, readonly TicketStatus[]> = {
  new: ['in_progress'],
  in_progress: ['waiting_user', 'resolved'],
  waiting_user: ['in_progress', 'resolved'],
  resolved: ['in_progress', 'closed'],
  closed: [],
};

const rowSelect = {
  ref: true,
  accountRef: true,
  category: true,
  priority: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface QueueRow {
  ref: string;
  category: string;
  priority: string;
  status: TicketStatus;
  assigneeCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Tickets as staff see them. The database returns only those assigned to the
 * caller, so a reassigned ticket is gone for its previous owner at once. To a
 * Super Admin it returns them all.
 */
@Injectable()
export class AdminTicketsService {
  constructor(
    private readonly db: AdminDb,
    private readonly tickets: SupportTicketsService,
  ) {}

  list(actor: AdminActor, query: TicketsQuery) {
    const where: Prisma.SupportTicketWhereInput = {
      status: query.status ?? (query.open ? { not: 'closed' } : undefined),
      category: query.category ? { in: query.category } : undefined,
    };
    return this.db.run(actor, { action: 'tickets.list' }, async (tx) => {
      const data = await tx.supportTicket.findMany({
        where,
        select: rowSelect,
        orderBy: [{ updatedAt: 'desc' }, { ref: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const total = await tx.supportTicket.count({
        where,
        select: { ref: true },
      });
      return paged(data, total.ref, query);
    });
  }

  read(actor: AdminActor, ref: string) {
    return this.db.run(actor, this.entry('tickets.read', ref), (tx) =>
      this.detail(tx, ref),
    );
  }

  /** Codes, kinds and load only, for handing out work. */
  queue(actor: AdminActor, query: QueueQuery) {
    const where = Prisma.join(
      [
        query.status
          ? Prisma.sql`status = ${query.status}`
          : Prisma.sql`status <> 'closed'`,
        ...(query.category
          ? [Prisma.sql`category = ANY(${query.category})`]
          : []),
      ],
      ' AND ',
    );
    return this.db.run(actor, { action: 'tickets.read_queue' }, async (tx) => {
      const data = await tx.$queryRaw<QueueRow[]>`
        SELECT ref, category, priority, status, assignee_code AS "assigneeCode",
          created_at AS "createdAt", updated_at AS "updatedAt"
        FROM admin.ticket_queue WHERE ${where}
        ORDER BY (assignee_code IS NULL) DESC, created_at, ref
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`;
      const [{ total }] = await tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM admin.ticket_queue WHERE ${where}`;
      const staff = await tx.$queryRaw<
        { code: string; displayName: string; openTickets: number }[]
      >`
        SELECT code, display_name AS "displayName", open_tickets AS "openTickets"
        FROM admin.support_workload ORDER BY open_tickets, code`;
      return { ...paged(data, total, query), staff };
    });
  }

  assign(actor: AdminActor, ref: string, dto: AssignDto) {
    return this.db.run(
      actor,
      { ...this.entry('tickets.assign', ref), reasonCode: dto.reason },
      async (tx) => {
        const [{ done }] = await tx.$queryRaw<{ done: boolean }[]>`
          SELECT admin.assign_ticket(${ref}, ${dto.staff}) AS done`;
        if (!done) {
          throw new ConflictError(
            'Không giao được: yêu cầu đã đóng, đã thuộc người này hoặc người nhận không còn nhận việc',
            ErrorCode.STATE_CONFLICT,
          );
        }
        return { ref, assigneeCode: dto.staff };
      },
    );
  }

  /** Repeating it with the same request id sends nothing twice. */
  async reply(actor: AdminActor, ref: string, dto: ReplyDto) {
    const result = await this.db.run(
      actor,
      this.entry('tickets.reply', ref),
      async (tx) => {
        const ticket = await this.lock(tx, ref);
        const sent = await tx.supportTicketMessage.findFirst({
          where: {
            ticketId: ticket.id,
            author: 'staff',
            clientRequestId: dto.clientRequestId,
          },
          select: { body: true },
        });
        if (sent) {
          verifyFingerprint(sent.body, dto.body);
          return this.detail(tx, ref);
        }
        if (ticket.status === 'closed') this.closed();
        await tx.supportTicketMessage.create({
          data: {
            ticketId: ticket.id,
            author: 'staff',
            body: dto.body,
            clientRequestId: dto.clientRequestId,
          },
          select: { id: true },
        });
        await this.move(tx, actor, ticket, dto.status);
        return this.detail(tx, ref);
      },
    );
    // Stored already: when this fails the worker tells the user later.
    void this.tickets.notifyReplies().catch(() => undefined);
    return result;
  }

  addNote(actor: AdminActor, ref: string, body: string) {
    return this.db.run(actor, this.entry('tickets.note', ref), async (tx) => {
      const { id } = await this.lock(tx, ref);
      await tx.adminTicketNote.create({
        data: { ticketId: id, staffCode: actor.code, body },
        select: { id: true },
      });
      return this.detail(tx, ref);
    });
  }

  update(actor: AdminActor, ref: string, dto: UpdateTicketDto) {
    return this.db.run(
      actor,
      {
        ...this.entry('tickets.update', ref),
        reasonCode: dto.status ?? dto.priority,
      },
      async (tx) => {
        const ticket = await this.lock(tx, ref);
        if (ticket.status !== dto.from) {
          throw new ConflictError(
            'Yêu cầu vừa được cập nhật. Hãy tải lại',
            ErrorCode.STATE_CONFLICT,
          );
        }
        if (dto.priority && dto.priority !== ticket.priority) {
          await tx.supportTicket.updateMany({
            where: { id: ticket.id },
            data: { priority: dto.priority },
          });
          await this.record(tx, actor, ticket.id, 'priority', dto.priority);
        }
        if (dto.status) await this.move(tx, actor, ticket, dto.status);
        return this.detail(tx, ref);
      },
    );
  }

  /** The assigned ticket, held until the transaction ends. */
  async lock(tx: AdminTx, ref: string) {
    const [ticket] = await tx.$queryRaw<
      { id: string; status: TicketStatus; priority: string }[]
    >`SELECT id, status, priority FROM public.support_tickets
      WHERE ref = ${ref} FOR UPDATE`;
    return ticket ?? this.missing();
  }

  async record(
    tx: AdminTx,
    actor: AdminActor,
    ticketId: string,
    kind: 'status' | 'priority' | 'escalated',
    detail: string,
  ) {
    await tx.$executeRaw`
      INSERT INTO admin.ticket_events (ticket_id, kind, detail, staff_code)
      VALUES (${ticketId}::uuid, ${kind}, ${detail}, ${actor.code})`;
  }

  private async move(
    tx: AdminTx,
    actor: AdminActor,
    ticket: { id: string; status: TicketStatus },
    to: TicketStatus,
  ) {
    const now = new Date();
    // A first answer takes the ticket into work on the way.
    const path: TicketStatus[] =
      ticket.status === 'new' && to !== 'in_progress' && to !== 'new'
        ? ['in_progress', to]
        : [to];
    let from = ticket.status;
    for (const next of path) {
      if (next === from) continue;
      if (!NEXT_STATUSES[from].includes(next)) {
        throw new BusinessRuleError(
          ErrorCode.STATE_CONFLICT,
          'Không thể chuyển yêu cầu sang trạng thái này',
        );
      }
      await this.record(tx, actor, ticket.id, 'status', next);
      from = next;
    }
    await tx.supportTicket.updateMany({
      where: { id: ticket.id },
      data: {
        status: to,
        updatedAt: now,
        resolvedAt:
          to === 'resolved' ? now : to === 'closed' ? undefined : null,
        ...(to === 'closed' && { closedAt: now }),
      },
    });
  }

  private async detail(tx: AdminTx, ref: string) {
    const ticket = await tx.supportTicket.findUnique({
      where: { ref },
      select: {
        ...rowSelect,
        messages: {
          select: { id: true, author: true, body: true, createdAt: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        notes: {
          select: { id: true, staffCode: true, body: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        },
        events: {
          select: { kind: true, detail: true, staffCode: true, at: true },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!ticket) this.missing();
    return {
      ...ticket,
      nextStatuses: NEXT_STATUSES[ticket.status as TicketStatus],
    };
  }

  private entry(action: string, ref: string) {
    return { action, objectType: 'ticket', objectRef: ref, caseRef: ref };
  }

  private missing(): never {
    throw new NotFoundError(
      'Không tìm thấy yêu cầu trong phạm vi của bạn',
      ErrorCode.TICKET_NOT_FOUND,
    );
  }

  private closed(): never {
    throw new ConflictError('Yêu cầu này đã đóng', ErrorCode.TICKET_CLOSED);
  }
}
