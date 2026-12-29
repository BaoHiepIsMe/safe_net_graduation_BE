import { Injectable } from '@nestjs/common';
import { ErrorCode } from '../../../common/constants/error-codes';
import { ConflictError, NotFoundError } from '../../../common/errors/app.error';
import { paged } from '../../../common/swagger/zod-body';
import type { Prisma } from '../../../generated/prisma/client';
import { proposalRef } from '../approvals/admin-approvals.service';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import { ADMIN_ROLES, permissionsOf } from '../core/admin-permissions';
import { requireQuota } from '../core/admin-quota';
import type { AdminActor } from '../core/admin-route.decorator';
import type {
  ChangeRoleDto,
  DisableStaffDto,
  InviteStaffDto,
  RestoreStaffDto,
  StaffQuery,
} from './admin-staff.schemas';

/** Invitations are mail, and mail is shared with the sign-in codes. */
const INVITES_PER_DAY = 10;

const staffSelect = {
  id: true,
  code: true,
  displayName: true,
  role: true,
  status: true,
  createdAt: true,
  activatedAt: true,
  disabledAt: true,
} as const satisfies Prisma.AdminStaffSelect;
type Row = Prisma.AdminStaffGetPayload<{ select: typeof staffSelect }>;

export interface Invitation {
  mailState: string;
  expiresAt: Date;
}

/**
 * People who work here. New rights always take a second Super Admin; taking
 * them away from anyone but a Super Admin works at once.
 */
@Injectable()
export class AdminStaffService {
  constructor(private readonly db: AdminDb) {}

  list(actor: AdminActor, query: StaffQuery) {
    const where = { status: query.status, role: query.role };
    return this.db.run(actor, { action: 'staff.list' }, async (tx) => {
      const rows = await tx.adminStaff.findMany({
        where,
        select: staffSelect,
        orderBy: [{ createdAt: 'desc' }, { code: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const total = await tx.adminStaff.count({ where, select: { id: true } });
      return paged(await this.view(tx, actor, rows), total.id, query);
    });
  }

  /** Roles are fixed in the code, so this is the matrix itself. */
  roles(actor: AdminActor) {
    return this.db.run(actor, { action: 'staff.read_roles' }, () =>
      Promise.resolve(
        ADMIN_ROLES.map((role) => ({ role, permissions: permissionsOf(role) })),
      ),
    );
  }

  read(actor: AdminActor, code: string) {
    return this.db.run(actor, entry('staff.read', code), (tx) =>
      this.detail(tx, actor, code),
    );
  }

  invite(actor: AdminActor, dto: InviteStaffDto) {
    return this.db.run(
      actor,
      { action: 'staff.propose_invite', reasonCode: dto.role },
      async (tx) => {
        await requireQuota(
          tx,
          actor,
          'staff.propose_invite',
          INVITES_PER_DAY,
          '1 day',
        );
        const [{ result }] = await tx.$queryRaw<
          { result: { ref?: string; error?: string } }[]
        >`SELECT admin.propose_staff_invite(${dto.email}, ${dto.displayName},
            ${dto.role}, ${dto.clientRequestId}::uuid) AS result`;
        return { ref: proposalRef(result) };
      },
    );
  }

  changeRole(actor: AdminActor, code: string, dto: ChangeRoleDto) {
    return this.propose(actor, code, 'role', dto.role, dto.clientRequestId);
  }

  restore(actor: AdminActor, code: string, dto: RestoreStaffDto) {
    return this.propose(actor, code, 'restore', null, dto.clientRequestId);
  }

  /** `ref` is the proposal when it needs one, null when it is done. */
  async disable(
    actor: AdminActor,
    code: string,
    dto: DisableStaffDto,
  ): Promise<{ ref: string | null }> {
    const needsApproval = await this.db.run(
      actor,
      { ...entry('staff.disable', code), reasonCode: dto.reasonCode },
      async (tx) => {
        const [{ problem }] = await tx.$queryRaw<{ problem: string | null }[]>`
          SELECT admin.disable_staff(${code}) AS problem`;
        if (problem === 'needs_approval') return true;
        if (problem) this.refuse(problem);
        return false;
      },
    );
    return needsApproval
      ? this.propose(
          actor,
          code,
          'disable',
          dto.reasonCode,
          dto.clientRequestId,
        )
      : { ref: null };
  }

  resendInvite(actor: AdminActor, code: string) {
    return this.db.run(
      actor,
      entry('staff.resend_invite', code),
      async (tx) => {
        await requireQuota(
          tx,
          actor,
          'staff.resend_invite',
          INVITES_PER_DAY,
          '1 day',
        );
        const [{ done }] = await tx.$queryRaw<{ done: boolean }[]>`
          SELECT admin.resend_staff_invite(${code}) AS done`;
        if (!done) this.refuse('stale');
        return this.detail(tx, actor, code);
      },
    );
  }

  private propose(
    actor: AdminActor,
    code: string,
    change: 'role' | 'disable' | 'restore',
    detail: string | null,
    requestId: string,
  ) {
    return this.db.run(
      actor,
      { ...entry(`staff.propose_${change}`, code), reasonCode: detail },
      async (tx) => {
        const [{ result }] = await tx.$queryRaw<
          { result: { ref?: string; error?: string } }[]
        >`SELECT admin.propose_staff_change(${code}, ${change}, ${detail},
            ${requestId}::uuid) AS result`;
        if (result.error) this.refuse(result.error);
        return { ref: proposalRef(result) };
      },
    );
  }

  private refuse(problem: string): never {
    if (problem === 'missing') {
      throw new NotFoundError('Không tìm thấy nhân viên này');
    }
    if (problem === 'stale') {
      throw new ConflictError(
        'Trạng thái của nhân viên đã đổi. Hãy tải lại',
        ErrorCode.STATE_CONFLICT,
      );
    }
    proposalRef({ error: problem });
    throw new Error('unreachable');
  }

  private async detail(tx: AdminTx, actor: AdminActor, code: string) {
    const row = await tx.adminStaff.findUnique({
      where: { code },
      select: staffSelect,
    });
    if (!row) this.refuse('missing');
    return (await this.view(tx, actor, [row]))[0];
  }

  private async view(tx: AdminTx, actor: AdminActor, rows: Row[]) {
    const ids = rows.map((row) => row.id);
    const invitations = await tx.$queryRaw<
      (Invitation & { staffId: string })[]
    >`SELECT staff_id AS "staffId", mail_state AS "mailState", expires_at AS "expiresAt"
      FROM admin.staff_invitations WHERE staff_id = ANY(${ids}::uuid[])`;
    const waiting = await tx.adminApproval.findMany({
      where: {
        kind: 'staff_change',
        subjectRef: { in: rows.map((row) => row.code) },
        status: 'pending',
        expiresAt: { gt: new Date() },
      },
      select: { ref: true, subjectRef: true },
    });
    return rows.map(({ id, ...row }) => {
      const sent = invitations.find((item) => item.staffId === id);
      return {
        ...row,
        isSelf: id === actor.staffId,
        invitation: sent
          ? { mailState: sent.mailState, expiresAt: sent.expiresAt }
          : null,
        pendingApproval:
          waiting.find((item) => item.subjectRef === row.code)?.ref ?? null,
      };
    });
  }
}

function entry(action: string, code: string) {
  return { action, objectType: 'staff', objectRef: code };
}
