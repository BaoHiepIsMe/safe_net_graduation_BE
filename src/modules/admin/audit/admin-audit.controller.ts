import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';
import {
  ApiZodQuery,
  paged,
  pageQuery,
  zod,
} from '../../../common/swagger/zod-body';

const auditQuery = z.strictObject({
  ...pageQuery,
  result: z.enum(['ok', 'denied', 'failed']).optional(),
  staff: z
    .string()
    .regex(/^NV-[2-9A-HJKMNP-Z]{6,16}$/)
    .optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
type AuditQuery = z.infer<typeof auditQuery>;

const DAY_MS = 24 * 60 * 60_000;

@Injectable()
export class AdminAuditService {
  constructor(private readonly db: AdminDb) {}

  /** Newest first; reading the audit is audited too. */
  list(actor: AdminActor, query: AuditQuery) {
    const day = (value: string) => new Date(`${value}T00:00:00+07:00`);
    const where = (
      scope: Prisma.AdminAuditLogWhereInput,
    ): Prisma.AdminAuditLogWhereInput => ({
      AND: [
        scope,
        {
          result: query.result,
          staffCode: query.staff,
          at: {
            gte: query.from && day(query.from),
            lt: query.to && new Date(day(query.to).getTime() + DAY_MS),
          },
        },
      ],
    });
    return this.db.run(actor, { action: 'audit.read' }, async (tx) => {
      const visible = where(await this.scope(tx, actor));
      const rows = await tx.adminAuditLog.findMany({
        where: visible,
        orderBy: { id: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: {
          id: true,
          at: true,
          staffCode: true,
          staffRole: true,
          action: true,
          objectType: true,
          objectRef: true,
          caseRef: true,
          reasonCode: true,
          result: true,
          approverCode: true,
        },
      });
      const total = await tx.adminAuditLog.count({ where: visible });
      return paged(
        rows.map((row) => ({ ...row, id: row.id.toString() })),
        total,
        query,
      );
    });
  }

  integrity(actor: AdminActor) {
    return this.db.run(actor, { action: 'audit.verify' }, async (tx) => {
      const [row] = await tx.$queryRaw<{ broken: bigint | null }[]>`
        SELECT admin.first_broken_audit_log() AS broken`;
      return {
        intact: row.broken === null,
        firstBrokenId: row.broken?.toString() ?? null,
        checkedAt: new Date(),
      };
    });
  }

  /** Support sees their own actions, Security also those on their cases. */
  private async scope(
    tx: AdminTx,
    actor: AdminActor,
  ): Promise<Prisma.AdminAuditLogWhereInput> {
    if (actor.role === 'super_admin' || actor.role === 'auditor') return {};
    const own = { staffId: actor.staffId };
    if (actor.role !== 'security') return own;
    const incidents = await tx.adminIncident.findMany({
      select: { ref: true },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return {
      OR: [own, { caseRef: { in: incidents.map((incident) => incident.ref) } }],
    };
  }
}

@ApiTags('Admin: audit')
@Controller('admin/audit')
export class AdminAuditController {
  constructor(private readonly audit: AdminAuditService) {}

  @AdminRoute('audit.read')
  @Get()
  @ApiOperation({ summary: 'Nhật ký thao tác trong phạm vi của nhân viên' })
  @ApiZodQuery(auditQuery)
  list(@Actor() actor: AdminActor, @Query(zod(auditQuery)) query: AuditQuery) {
    return this.audit.list(actor, query);
  }

  @AdminRoute('audit.verify')
  @Get('integrity')
  @ApiOperation({ summary: 'Kiểm tra chuỗi băm của nhật ký' })
  integrity(@Actor() actor: AdminActor) {
    return this.audit.integrity(actor);
  }
}
