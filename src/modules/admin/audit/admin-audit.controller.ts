import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client';
import { AdminDb } from '../core/admin-db.service';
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
    const where: Prisma.AdminAuditLogWhereInput = {
      AND: [
        this.scope(actor),
        {
          result: query.result,
          staffCode: query.staff,
          at: {
            gte: query.from && day(query.from),
            lt: query.to && new Date(day(query.to).getTime() + DAY_MS),
          },
        },
      ],
    };
    return this.db.run(actor, { action: 'audit.read' }, async (tx) => {
      const rows = await tx.adminAuditLog.findMany({
        where,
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
      const total = await tx.adminAuditLog.count({ where });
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
  private scope(actor: AdminActor): Prisma.AdminAuditLogWhereInput {
    return actor.role === 'super_admin' || actor.role === 'auditor'
      ? {}
      : { staffId: actor.staffId };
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

  @AdminRoute('audit.read')
  @Get('integrity')
  @ApiOperation({ summary: 'Kiểm tra chuỗi băm của nhật ký' })
  integrity(@Actor() actor: AdminActor) {
    return this.audit.integrity(actor);
  }
}
