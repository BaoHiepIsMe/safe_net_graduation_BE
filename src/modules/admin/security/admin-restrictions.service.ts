import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { NotFoundError } from '../../../common/errors/app.error';
import { paged } from '../../../common/swagger/zod-body';
import type { Prisma } from '../../../generated/prisma/client';
import { RESTRICTABLE_FEATURES } from '../../restrictions/restricted-feature.guard';
import { proposalRef } from '../approvals/admin-approvals.service';
import { AdminDb } from '../core/admin-db.service';
import type { AdminActor } from '../core/admin-route.decorator';
import type {
  ProposeLiftDto,
  ProposeRestrictionDto,
  restrictionsQuery,
} from './admin-security.schemas';
import { restrictionSelect } from './admin-security.service';

/** How long a warning stays on record; it takes nothing away. */
const WARNING_DAYS = 90;

@Injectable()
export class AdminRestrictionsService {
  constructor(private readonly db: AdminDb) {}

  list(actor: AdminActor, query: z.infer<typeof restrictionsQuery>) {
    const now = new Date();
    const active = { liftedAt: null, endsAt: { gt: now } };
    const where: Prisma.AdminRestrictionWhereInput =
      query.state === 'active'
        ? active
        : query.state === 'past'
          ? { NOT: active }
          : {};
    return this.db.run(actor, { action: 'restrictions.list' }, async (tx) => {
      const data = await tx.adminRestriction.findMany({
        where,
        select: restrictionSelect,
        orderBy: [{ startsAt: 'desc' }, { ref: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const total = await tx.adminRestriction.count({
        where,
        select: { ref: true },
      });
      return paged(data, total.ref, query);
    });
  }

  read(actor: AdminActor, ref: string) {
    return this.db.run(
      actor,
      {
        action: 'restrictions.read',
        objectType: 'restriction',
        objectRef: ref,
      },
      async (tx) => {
        const row = await tx.adminRestriction.findUnique({
          where: { ref },
          select: restrictionSelect,
        });
        if (!row) {
          throw new NotFoundError(
            'Không tìm thấy hạn chế trong phạm vi của bạn',
          );
        }
        return row;
      },
    );
  }

  propose(actor: AdminActor, dto: ProposeRestrictionDto) {
    const days = dto.level === 'warning' ? WARNING_DAYS : dto.days;
    const features =
      dto.level === 'warning'
        ? []
        : dto.level === 'feature'
          ? [dto.feature]
          : [...RESTRICTABLE_FEATURES];
    return this.db.run(
      actor,
      {
        action: 'restrictions.propose',
        objectType: 'incident',
        objectRef: dto.incident,
        caseRef: dto.incident,
        reasonCode: `${dto.level}:${dto.reasonCode}`,
      },
      async (tx) => {
        const [{ result }] = await tx.$queryRaw<
          { result: { ref?: string; error?: string } }[]
        >`SELECT admin.propose_restriction(${dto.incident}, ${dto.level},
            ${features}::text[], ${dto.reasonCode}, ${days}::int,
            ${dto.rationale}, ${dto.clientRequestId}::uuid) AS result`;
        return { ref: proposalRef(result) };
      },
    );
  }

  proposeLift(actor: AdminActor, ref: string, dto: ProposeLiftDto) {
    return this.db.run(
      actor,
      {
        action: 'restrictions.propose_lift',
        objectType: 'restriction',
        objectRef: ref,
        reasonCode: dto.reasonCode,
      },
      async (tx) => {
        const [{ result }] = await tx.$queryRaw<
          { result: { ref?: string; error?: string } }[]
        >`SELECT admin.propose_lift(${ref}, ${dto.reasonCode},
            ${dto.rationale}, ${dto.clientRequestId}::uuid) AS result`;
        return { ref: proposalRef(result) };
      },
    );
  }
}
