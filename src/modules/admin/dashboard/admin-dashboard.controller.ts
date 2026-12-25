import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiZodQuery, zod } from '../../../common/swagger/zod-body';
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
        ...(may('tickets.read_assigned') && { myTickets: await myTickets(tx) }),
        ...(may('security.read_assigned') && {
          myIncidents: await myIncidents(tx),
        }),
        ...(may('approvals.decide') && {
          pendingApprovals: await waitingFor(tx, actor),
        }),
        ...(may('ratings.read_assigned_redacted') && {
          myFeedback: (
            await tx.adminRatingFeedback.count({
              where: { status: { not: 'done' } },
              select: { ref: true },
            })
          ).ref,
        }),
        ...(may('ratings.read_summary') && {
          ratings: await this.ratings.readSummary(tx, 'all'),
        }),
        ...(actor.role !== 'auditor' && { pushes24h: totals.pushes24h }),
      };
    });
  }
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
    },
    select: { ref: true },
  });
  return waiting.ref;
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
}
