import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../../common/constants/error-codes';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../common/errors/app.error';
import { paged, pageQuery } from '../../../common/swagger/zod-body';
import { Prisma } from '../../../generated/prisma/client';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import type { AdminActor } from '../core/admin-route.decorator';

export const APPROVAL_KINDS = [
  'restriction',
  'restriction_lift',
  'announcement',
  'staff_change',
] as const;

export const approvalsQuery = z.strictObject({
  ...pageQuery,
  status: z
    .enum(['pending', 'applied', 'rejected', 'withdrawn', 'expired'])
    .optional(),
  kind: z.enum(APPROVAL_KINDS).optional(),
});
type ApprovalsQuery = z.infer<typeof approvalsQuery>;

export const decisionBody = z
  .strictObject({
    /** The content the approver read; anything else is refused. */
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    decision: z.enum(['approve', 'reject']),
    reasonCode: z
      .enum([
        'insufficient_evidence',
        'disproportionate',
        'wrong_target',
        'unclear_content',
        'wrong_time',
        'not_needed',
      ])
      .optional(),
  })
  .refine((dto) => dto.decision === 'approve' || dto.reasonCode, {
    message: 'Hãy chọn lý do từ chối',
  });
type DecisionDto = z.infer<typeof decisionBody>;

const rowSelect = {
  ref: true,
  kind: true,
  subjectRef: true,
  caseRef: true,
  required: true,
  status: true,
  requesterId: true,
  createdAt: true,
  expiresAt: true,
  settledAt: true,
  decisions: {
    select: { approverId: true, decision: true, reasonCode: true, at: true },
    orderBy: { at: 'asc' },
  },
} as const satisfies Prisma.AdminApprovalSelect;
type Row = Prisma.AdminApprovalGetPayload<{ select: typeof rowSelect }>;
type Staff = Map<
  string,
  { code: string; invitedById: string | null; sponsorId: string | null }
>;

/**
 * Every change that takes two people: restrictions and their early end,
 * announcements and staff rights. What is approved is what the proposer
 * stored, and the database applies it with the last approval.
 */
@Injectable()
export class AdminApprovalsService {
  constructor(private readonly db: AdminDb) {}

  /** Super Admins see all proposals, others the ones they made. */
  list(actor: AdminActor, query: ApprovalsQuery) {
    const past = { expiresAt: { lte: new Date() } };
    const where: Prisma.AdminApprovalWhereInput = {
      kind: query.kind,
      // One past its time is over even before the worker says so.
      ...(query.status === 'pending' && { status: 'pending', NOT: past }),
      ...(query.status === 'expired' && {
        OR: [{ status: 'expired' }, { status: 'pending', ...past }],
      }),
      ...(query.status &&
        !['pending', 'expired'].includes(query.status) && {
          status: query.status,
        }),
    };
    return this.db.run(actor, { action: 'approvals.list' }, async (tx) => {
      const rows = await tx.adminApproval.findMany({
        where,
        select: rowSelect,
        orderBy: [{ createdAt: 'desc' }, { ref: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const total = await tx.adminApproval.count({
        where,
        select: { ref: true },
      });
      const codes = await this.codes(tx, actor, rows);
      return paged(
        rows.map((row) => this.view(actor, row, codes)),
        total.ref,
        query,
      );
    });
  }

  read(actor: AdminActor, ref: string) {
    return this.db.run(actor, entry('approvals.read', ref), (tx) =>
      this.detail(tx, actor, ref),
    );
  }

  decide(actor: AdminActor, ref: string, dto: DecisionDto) {
    return this.db.run(
      actor,
      {
        ...entry('approvals.decide', ref),
        reasonCode: dto.reasonCode ?? dto.decision,
        approverCode: actor.code,
      },
      async (tx) => {
        const [{ result }] = await tx.$queryRaw<
          { result: { error?: string; status?: string } }[]
        >`SELECT admin.decide_approval(${ref}, ${dto.payloadHash},
            ${dto.decision}, ${dto.reasonCode ?? null}) AS result`;
        if (result.error) refuse(result.error);
        const now = await this.detail(tx, actor, ref);
        if (now.kind === 'staff_change' && now.status === 'applied') {
          // The answer names the proposal; this row names whom it changed.
          await this.db.recordSystem(
            {
              action: 'staff.changed',
              objectType: 'staff',
              objectRef: now.subjectRef,
              caseRef: ref,
              reasonCode: (now.payload as { change: string }).change,
              approverCode: actor.code,
              staff: { id: actor.staffId, code: actor.code, role: actor.role },
            },
            'ok',
            actor.correlationId,
            tx,
          );
        }
        return now;
      },
    );
  }

  withdraw(actor: AdminActor, ref: string) {
    return this.db.run(actor, entry('approvals.withdraw', ref), async (tx) => {
      const [{ done }] = await tx.$queryRaw<{ done: boolean }[]>`
        SELECT admin.withdraw_approval(${ref}) AS done`;
      if (!done) refuse('settled');
      return this.detail(tx, actor, ref);
    });
  }

  private async detail(tx: AdminTx, actor: AdminActor, ref: string) {
    const row = await tx.adminApproval.findUnique({
      where: { ref },
      select: { ...rowSelect, payload: true, payloadHash: true },
    });
    if (!row) refuse('missing');
    const { payload, payloadHash } = row;
    return {
      ...this.view(actor, row, await this.codes(tx, actor, [row])),
      payload,
      payloadHash,
    };
  }

  private async codes(tx: AdminTx, actor: AdminActor, rows: Row[]) {
    const ids = rows.flatMap((row) => [
      row.requesterId,
      ...row.decisions.map((decision) => decision.approverId),
    ]);
    const staff = await tx.adminStaff.findMany({
      where: { id: { in: [...ids, actor.staffId] } },
      select: { id: true, code: true, invitedById: true, sponsorId: true },
    });
    return new Map(staff.map((member) => [member.id, member]));
  }

  private view(actor: AdminActor, row: Row, codes: Staff) {
    const over = row.status === 'pending' && row.expiresAt <= new Date();
    const status = over ? 'expired' : row.status;
    const mine = row.requesterId === actor.staffId;
    const answered = row.decisions.some(
      (decision) => decision.approverId === actor.staffId,
    );
    // As admin.decide_approval would answer.
    const broughtInBy = (member: string, other: string) => {
      const staff = codes.get(member);
      return staff?.invitedById === other || staff?.sponsorId === other;
    };
    const tied =
      row.kind === 'staff_change' &&
      (row.subjectRef === actor.code ||
        broughtInBy(row.requesterId, actor.staffId) ||
        broughtInBy(actor.staffId, row.requesterId));
    return {
      ref: row.ref,
      kind: row.kind,
      subjectRef: row.subjectRef,
      caseRef: row.caseRef,
      status,
      required: row.required,
      requesterCode: codes.get(row.requesterId)?.code ?? null,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      settledAt: row.settledAt,
      decisions: row.decisions.map(({ approverId, ...decision }) => ({
        ...decision,
        approverCode: codes.get(approverId)?.code ?? null,
      })),
      mayDecide:
        status === 'pending' &&
        actor.role === 'super_admin' &&
        !mine &&
        !tied &&
        !answered,
      mayWithdraw: status === 'pending' && mine,
    };
  }
}

/** For the services that propose: the code of the proposal, or the refusal. */
export function proposalRef(result: { ref?: string; error?: string }) {
  return result.ref ?? refuse(result.error ?? 'not_ready');
}

export function entry(action: string, ref: string) {
  return { action, objectType: 'approval', objectRef: ref };
}

function refuse(problem: string): never {
  const conflict = (message: string): never => {
    throw new ConflictError(message, ErrorCode.STATE_CONFLICT);
  };
  switch (problem) {
    case 'missing':
      throw new NotFoundError('Không tìm thấy đề xuất trong phạm vi của bạn');
    case 'not_allowed':
      throw new ForbiddenError('Bạn không còn quyền duyệt');
    case 'self':
      throw new ForbiddenError(
        'Bạn không thể duyệt đề xuất của chính mình',
        ErrorCode.ADMIN_SELF_APPROVAL,
      );
    case 'own':
      throw new ForbiddenError(
        'Bạn không thể thay đổi quyền của chính mình',
        ErrorCode.ADMIN_SELF_APPROVAL,
      );
    case 'related':
      throw new ForbiddenError(
        'Một trong hai người đã giới thiệu người kia nên không thể duyệt thay đổi nhân viên của nhau. Cần một Super Admin khác',
        ErrorCode.ADMIN_SELF_APPROVAL,
      );
    case 'known':
      return conflict(
        'Đã có nhân viên dùng hộp thư này. Nếu người đó đã bị vô hiệu, hãy khôi phục',
      );
    case 'last_super_admins':
      return conflict('Phải luôn còn ít nhất hai Super Admin đang hoạt động');
    case 'twice':
      return conflict('Bạn đã trả lời đề xuất này');
    case 'settled':
      return conflict('Đề xuất này không còn chờ duyệt');
    case 'changed':
      return conflict('Nội dung không khớp với bản bạn đã đọc. Hãy tải lại');
    case 'requester':
      return conflict('Người đề xuất không còn quyền đề xuất việc này');
    case 'subject':
      return conflict('Đối tượng đã thay đổi, đề xuất này không áp dụng được');
    case 'stale':
      return conflict('Nội dung đã đổi từ lúc bạn mở. Hãy tải lại');
    case 'late':
      return conflict('Giờ hẹn gửi đã qua. Hãy đặt lại giờ gửi');
    case 'pending':
      return conflict('Đã có một đề xuất đang chờ duyệt cho đối tượng này');
    case 'reused':
      throw new AppError(
        ErrorCode.STATE_CONFLICT,
        'Mã yêu cầu này đã dùng cho một đề xuất khác',
        409,
      );
    case 'bounds':
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Thời hạn hoặc phạm vi không hợp lệ',
        400,
      );
    default:
      return conflict(
        'Chưa đề xuất được: vụ việc phải do bạn giữ, đã xác minh và có tài khoản đang hoạt động',
      );
  }
}
