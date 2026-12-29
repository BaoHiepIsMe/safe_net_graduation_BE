import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { ErrorCode } from '../../../common/constants/error-codes';
import {
  AppError,
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../../common/errors/app.error';
import { paged } from '../../../common/swagger/zod-body';
import { Prisma } from '../../../generated/prisma/client';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import { requireQuota } from '../core/admin-quota';
import type { AdminActor } from '../core/admin-route.decorator';
import type {
  assignIncidentBody,
  EscalateDto,
  IncidentsQuery,
  IncidentStatus,
  linkAccountBody,
  openIncidentBody,
} from './admin-security.schemas';

/** Both ends of an incident are final; an appeal opens a new one. */
const NEXT_STATUSES: Record<IncidentStatus, readonly IncidentStatus[]> = {
  new: ['investigating', 'dismissed'],
  investigating: ['confirmed', 'dismissed'],
  confirmed: ['closed'],
  dismissed: [],
  closed: [],
};
const LOOKUPS_AN_HOUR = 20;

const rowSelect = {
  ref: true,
  kind: true,
  source: true,
  ticketRef: true,
  accountRef: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class AdminSecurityService {
  constructor(private readonly db: AdminDb) {}

  /** Totals of technical signals and of the cases, about nobody. */
  summary(actor: AdminActor) {
    return this.db.run(
      actor,
      { action: 'security.read_summary' },
      async (tx) => {
        const signals = await tx.$queryRaw<
          { signal: string; last24h: number; last7d: number }[]
        >`
          SELECT substr(metric, 8) AS signal,
            sum(requests) FILTER (WHERE slot > now() - interval '24 hours')::int AS last24h,
            sum(requests)::int AS last7d
          FROM admin.service_counters
          WHERE metric LIKE 'signal.%' AND slot > now() - interval '7 days'
          GROUP BY metric`;
        const days = await tx.$queryRaw<
          { day: Date; signal: string; count: number }[]
        >`
          SELECT (slot AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
            substr(metric, 8) AS signal, sum(requests)::int AS count
          FROM admin.service_counters
          WHERE metric LIKE 'signal.%'
            AND slot >= date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')
              AT TIME ZONE 'Asia/Ho_Chi_Minh' - interval '6 days'
          GROUP BY 1, 2 ORDER BY 1`;
        const [{ since }] = await tx.$queryRaw<{ since: Date | null }[]>`
          SELECT min(slot) AS since FROM admin.service_counters
          WHERE slot > now() - interval '7 days'`;
        return {
          measuredSince: since,
          signals: SIGNALS.map((signal) => ({
            signal,
            last24h: signals.find((row) => row.signal === signal)?.last24h ?? 0,
            last7d: signals.find((row) => row.signal === signal)?.last7d ?? 0,
          })),
          days: days.map((row) => ({
            ...row,
            day: row.day.toISOString().slice(0, 10),
          })),
        };
      },
    );
  }

  list(actor: AdminActor, query: IncidentsQuery) {
    const where: Prisma.AdminIncidentWhereInput = {
      status: query.status,
      kind: query.kind,
    };
    return this.db.run(actor, { action: 'incidents.list' }, async (tx) => {
      const data = await tx.adminIncident.findMany({
        where,
        select: rowSelect,
        orderBy: [{ updatedAt: 'desc' }, { ref: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const total = await tx.adminIncident.count({
        where,
        select: { ref: true },
      });
      return paged(data, total.ref, query);
    });
  }

  /** Codes, kinds and load only, for handing out work. */
  queue(actor: AdminActor, query: IncidentsQuery) {
    const where = Prisma.join(
      [
        query.status
          ? Prisma.sql`status = ${query.status}`
          : Prisma.sql`status NOT IN ('dismissed', 'closed')`,
        ...(query.kind ? [Prisma.sql`kind = ${query.kind}`] : []),
      ],
      ' AND ',
    );
    return this.db.run(
      actor,
      { action: 'incidents.read_queue' },
      async (tx) => {
        const data = await tx.$queryRaw<
          {
            ref: string;
            kind: string;
            source: string;
            status: IncidentStatus;
            assigneeCode: string | null;
            createdAt: Date;
            updatedAt: Date;
          }[]
        >`
          SELECT ref, kind, source, status, assignee_code AS "assigneeCode",
            created_at AS "createdAt", updated_at AS "updatedAt"
          FROM admin.incident_queue WHERE ${where}
          ORDER BY (assignee_code IS NULL) DESC, created_at, ref
          LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`;
        const [{ total }] = await tx.$queryRaw<{ total: number }[]>`
          SELECT count(*)::int AS total FROM admin.incident_queue WHERE ${where}`;
        const staff = await tx.$queryRaw<
          { code: string; displayName: string; openIncidents: number }[]
        >`
          SELECT code, display_name AS "displayName",
            open_incidents AS "openIncidents"
          FROM admin.security_workload ORDER BY open_incidents, code`;
        return { ...paged(data, total, query), staff };
      },
    );
  }

  read(actor: AdminActor, ref: string) {
    return this.db.run(actor, entry('incidents.read', ref), (tx) =>
      this.detail(tx, ref),
    );
  }

  /** Support's hand-over of an assigned ticket. */
  escalate(actor: AdminActor, ticketRef: string, dto: EscalateDto) {
    return this.db.run(
      actor,
      {
        action: 'tickets.escalate',
        objectType: 'ticket',
        objectRef: ticketRef,
        caseRef: ticketRef,
        reasonCode: dto.kind,
      },
      async (tx) => {
        const [{ ref }] = await tx.$queryRaw<{ ref: string | null }[]>`
          SELECT admin.escalate_ticket(${ticketRef}, ${dto.kind}, ${dto.summary}) AS ref`;
        if (!ref) {
          throw new ConflictError(
            'Không chuyển được: yêu cầu không thuộc bạn, đã đóng hoặc đang có vụ việc mở',
            ErrorCode.STATE_CONFLICT,
          );
        }
        return { ref };
      },
    );
  }

  open(actor: AdminActor, dto: z.infer<typeof openIncidentBody>) {
    return this.db.run(
      actor,
      (made: { ref: string }) => ({
        ...entry('incidents.open', made.ref),
        reasonCode: dto.kind,
      }),
      async (tx) => {
        const [{ ref }] = await tx.$queryRaw<{ ref: string }[]>`
          SELECT admin.open_incident(${dto.kind}, ${dto.summary}) AS ref`;
        return { ref };
      },
    );
  }

  assign(
    actor: AdminActor,
    ref: string,
    dto: z.infer<typeof assignIncidentBody>,
  ) {
    return this.db.run(
      actor,
      { ...entry('incidents.assign', ref), reasonCode: dto.reason },
      async (tx) => {
        const [{ done }] = await tx.$queryRaw<{ done: boolean }[]>`
          SELECT admin.assign_incident(${ref}, ${dto.staff}) AS done`;
        if (!done) {
          throw new ConflictError(
            'Không giao được: vụ việc đã đóng, đã thuộc người này hoặc người nhận không còn nhận việc',
            ErrorCode.STATE_CONFLICT,
          );
        }
        return { ref, assigneeCode: dto.staff };
      },
    );
  }

  addNote(actor: AdminActor, ref: string, body: string) {
    return this.db.run(actor, entry('incidents.note', ref), async (tx) => {
      const { id } = await this.lock(tx, ref);
      await tx.adminIncidentNote.create({
        data: { incidentId: id, staffCode: actor.code, body },
        select: { id: true },
      });
      return this.detail(tx, ref);
    });
  }

  setStatus(
    actor: AdminActor,
    ref: string,
    from: IncidentStatus,
    to: IncidentStatus,
  ) {
    return this.db.run(
      actor,
      { ...entry('incidents.update', ref), reasonCode: to },
      async (tx) => {
        const incident = await this.lock(tx, ref);
        if (incident.status !== from) {
          throw new ConflictError(
            'Vụ việc vừa được cập nhật. Hãy tải lại',
            ErrorCode.STATE_CONFLICT,
          );
        }
        if (!NEXT_STATUSES[from].includes(to)) {
          throw new BusinessRuleError(
            ErrorCode.STATE_CONFLICT,
            'Không thể chuyển vụ việc sang trạng thái này',
          );
        }
        const now = new Date();
        await tx.adminIncident.updateMany({
          where: { id: incident.id },
          data: {
            status: to,
            updatedAt: now,
            ...(NEXT_STATUSES[to].length === 0 && { closedAt: now }),
          },
        });
        await tx.$executeRaw`
          INSERT INTO admin.incident_events (incident_id, kind, detail, staff_code)
          VALUES (${incident.id}::uuid, 'status', ${to}, ${actor.code})`;
        return this.detail(tx, ref);
      },
    );
  }

  /** The same answer for "nobody" and "not someone the author has met". */
  linkAccount(
    actor: AdminActor,
    ref: string,
    dto: z.infer<typeof linkAccountBody>,
  ) {
    const action = 'incidents.link_account';
    return this.db.run(
      actor,
      { ...entry(action, ref), reasonCode: `by_${dto.by}` },
      async (tx) => {
        await requireQuota(tx, actor, action, LOOKUPS_AN_HOUR, '1 hour');
        const [{ account }] = await tx.$queryRaw<{ account: string | null }[]>`
          SELECT admin.link_incident_account(${ref}, ${dto.by}, ${dto.value}) AS account`;
        if (!account) {
          throw new NotFoundError(
            'Không tìm thấy tài khoản phù hợp trong phạm vi vụ việc này',
          );
        }
        return this.detail(tx, ref);
      },
    );
  }

  /**
   * Never done: ending the sessions of an account also takes its phones off
   * SOS, fall alerts, location and calls until someone signs in again, and no
   * way of keeping those running for a phone that may be in the wrong hands
   * has been proven safe. The answer says nothing about the account.
   */
  async refuseSessionRevocation(actor: AdminActor, ref: string) {
    const refusal = new AppError(
      ErrorCode.ADMIN_FEATURE_LOCKED,
      'Chức năng thu hồi phiên đang bị khóa vì lý do kỹ thuật',
      403,
    );
    await this.db.recordFailure(actor, entry('sessions.revoke', ref), refusal);
    throw refusal;
  }

  private async lock(tx: AdminTx, ref: string) {
    const [incident] = await tx.$queryRaw<
      { id: string; status: IncidentStatus }[]
    >`SELECT id, status FROM admin.security_incidents
      WHERE ref = ${ref} FOR UPDATE`;
    return incident ?? missing();
  }

  private async detail(tx: AdminTx, ref: string) {
    const incident = await tx.adminIncident.findUnique({
      where: { ref },
      select: {
        ...rowSelect,
        summary: true,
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
    if (!incident) missing();
    const [{ signals }] = await tx.$queryRaw<
      { signals: Record<string, 'none' | 'some' | 'many'> | null }[]
    >`SELECT admin.incident_signals(${ref}) AS signals`;
    const restrictions = incident.accountRef
      ? await tx.adminRestriction.findMany({
          where: { accountRef: incident.accountRef },
          select: restrictionSelect,
          orderBy: { startsAt: 'desc' },
          take: 20,
        })
      : [];
    return {
      ...incident,
      signals,
      restrictions,
      nextStatuses: NEXT_STATUSES[incident.status as IncidentStatus],
    };
  }
}

const SIGNALS = [
  'login_failed',
  'wrong_code',
  'code_limit',
  'wrong_invite_code',
  'rate_limited',
] as const;

export const restrictionSelect = {
  ref: true,
  accountRef: true,
  incidentRef: true,
  approvalRef: true,
  level: true,
  features: true,
  reasonCode: true,
  startsAt: true,
  endsAt: true,
  liftedAt: true,
  liftReason: true,
} as const;

function entry(action: string, ref: string) {
  return { action, objectType: 'incident', objectRef: ref, caseRef: ref };
}

function missing(): never {
  throw new NotFoundError('Không tìm thấy vụ việc trong phạm vi của bạn');
}
