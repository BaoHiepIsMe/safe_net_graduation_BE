import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiZodQuery, zod } from '../../../common/swagger/zod-body';
import { CameraServicesHealthService } from '../../cameras/camera-services-health.service';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import { isAllowed } from '../core/admin-permissions';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';
import { AdminRatingsService } from '../ratings/admin-ratings.controller';

const dashboardQuery = z.strictObject({
  bucket: z.enum(['day', 'week', 'month']).default('day'),
});

interface DashboardTotals {
  accounts: number;
  newAccounts7d: number;
  newAccounts30d: number;
  activeAccounts7d: number;
  activeAccounts30d: number;
  pendingDeletions: number;
  families: number;
  registrations: { start: string; count: number }[];
  tickets: Record<string, number>;
  pushes24h: { accepted: number; failed: number };
}

/** Counts for the first page; each role gets only its own part. */
@Injectable()
export class AdminDashboardService {
  constructor(
    private readonly db: AdminDb,
    private readonly ratings: AdminRatingsService,
    private readonly config: ConfigService,
    private readonly cameraServices: CameraServicesHealthService,
  ) {}

  read(actor: AdminActor, bucket: 'day' | 'week' | 'month') {
    return this.db.run(actor, { action: 'dashboard.read' }, async (tx) => {
      const [{ totals }] = await tx.$queryRaw<{ totals: DashboardTotals }[]>`
        SELECT admin.dashboard_totals(${bucket}) AS totals`;
      const may = (permission: Parameters<typeof isAllowed>[1]) =>
        isAllowed(actor.role, permission);
      const min = this.config.get<number>('admin.statsMinGroup') ?? 1;
      /** Null means "too few people to show", which is not zero. */
      const people = (count: number) =>
        count > 0 && count < min ? null : count;
      return {
        updatedAt: new Date(),
        timeZone: 'Asia/Ho_Chi_Minh',
        ...(actor.role === 'super_admin' && {
          accounts: {
            total: people(totals.accounts),
            new7d: people(totals.newAccounts7d),
            new30d: people(totals.newAccounts30d),
            active7d: people(totals.activeAccounts7d),
            active30d: people(totals.activeAccounts30d),
            pendingDeletions: people(totals.pendingDeletions),
            families: people(totals.families),
          },
          registrations: {
            bucket,
            points: totals.registrations.some(
              (point) => people(point.count) === null,
            )
              ? null
              : totals.registrations,
          },
        }),
        ...(may('tickets.read_queue') && { ticketQueue: totals.tickets }),
        // Every case is a Super Admin's to handle, but none is assigned to them.
        ...(actor.role === 'support' && { myTickets: await myTickets(tx) }),
        ...(actor.role === 'security' && {
          myIncidents: await myIncidents(tx),
        }),
        ...(may('approvals.decide') && {
          pendingApprovals: await waitingFor(tx, actor),
        }),
        ...(may('ratings.read_assigned_redacted') && {
          myFeedback: await openFeedback(tx),
        }),
        ...(may('ratings.read_summary') && {
          ratings: await this.ratings.readSummary(tx, 'all'),
        }),
        ...(actor.role === 'auditor'
          ? { audit7d: await auditFigures(tx) }
          : { pushes24h: totals.pushes24h }),
      };
    });
  }

  /** How much waits for the caller, for the bar above every page. */
  work(actor: AdminActor) {
    return this.db.run(actor, { action: 'dashboard.read_work' }, async (tx) => {
      const may = (permission: Parameters<typeof isAllowed>[1]) =>
        isAllowed(actor.role, permission);
      // Of all the cases, a Super Admin is told of those nobody has.
      const theirs = actor.role === 'super_admin' ? { assigneeId: null } : {};
      return {
        ...(may('approvals.decide') && {
          approvals: await waitingFor(tx, actor),
        }),
        ...(may('tickets.read_assigned') && {
          tickets: await tx.supportTicket
            .count({
              where: { status: { in: ['new', 'in_progress'] }, ...theirs },
              select: { ref: true },
            })
            .then((open) => open.ref),
        }),
        ...(may('ratings.read_assigned_redacted') && {
          feedback: await openFeedback(tx, theirs),
        }),
        ...(may('security.read_assigned') && {
          incidents: await tx.adminIncident
            .count({
              where: { status: { notIn: ['dismissed', 'closed'] }, ...theirs },
              select: { ref: true },
            })
            .then((open) => open.ref),
        }),
        // Only they can have the camera servers looked after.
        ...(actor.role === 'super_admin' && {
          system: this.cameraServices.problemCount(),
        }),
      };
    });
  }
}

/** What staff did in the last seven days, as numbers. */
async function auditFigures(tx: AdminTx) {
  const at = { gt: new Date(Date.now() - 7 * 86_400_000) };
  const results = await tx.adminAuditLog.groupBy({
    by: ['result'],
    where: { at },
    _count: { id: true },
  });
  const staff = await tx.adminAuditLog.groupBy({
    by: ['staffCode'],
    where: { at, staffCode: { not: null } },
  });
  const count = (result: string) =>
    results.find((row) => row.result === result)?._count.id ?? 0;
  return {
    done: count('ok'),
    denied: count('denied'),
    failed: count('failed'),
    staff: staff.length,
  };
}

/** The rows' own policy counts only what is assigned to the caller. */
async function myTickets(tx: AdminTx) {
  const groups = await tx.supportTicket.groupBy({
    by: ['status'],
    where: { status: { not: 'closed' } },
    _count: { ref: true },
  });
  return Object.fromEntries(
    groups.map((group) => [group.status, group._count.ref]),
  );
}

async function myIncidents(tx: AdminTx) {
  const groups = await tx.adminIncident.groupBy({
    by: ['status'],
    where: { status: { notIn: ['dismissed', 'closed'] } },
    _count: { ref: true },
  });
  return Object.fromEntries(
    groups.map((group) => [group.status, group._count.ref]),
  );
}

/** Proposals this Super Admin may still answer. */
async function waitingFor(tx: AdminTx, actor: AdminActor) {
  const waiting = await tx.adminApproval.count({
    where: {
      status: 'pending',
      expiresAt: { gt: new Date() },
      requesterId: { not: actor.staffId },
      decisions: { none: { approverId: actor.staffId } },
      // Nobody decides about themselves.
      NOT: { kind: 'staff_change', subjectRef: actor.code },
    },
    select: { ref: true },
  });
  return waiting.ref;
}

/** Filtered comments still to be handled by the caller. */
async function openFeedback(tx: AdminTx, theirs: { assigneeId?: null } = {}) {
  const open = await tx.adminRatingFeedback.count({
    where: { status: { not: 'done' }, ...theirs },
    select: { ref: true },
  });
  return open.ref;
}

@ApiTags('Admin: dashboard')
@Controller('admin/dashboard')
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  @AdminRoute('dashboard.read')
  @Get()
  @ApiOperation({ summary: 'Số liệu tổng hợp theo vai trò' })
  @ApiZodQuery(dashboardQuery)
  read(
    @Actor() actor: AdminActor,
    @Query(zod(dashboardQuery)) query: z.infer<typeof dashboardQuery>,
  ) {
    return this.dashboard.read(actor, query.bucket);
  }

  @AdminRoute('dashboard.read')
  @Get('work')
  @ApiOperation({ summary: 'Số việc đang chờ người gọi' })
  work(@Actor() actor: AdminActor) {
    return this.dashboard.work(actor);
  }
}
