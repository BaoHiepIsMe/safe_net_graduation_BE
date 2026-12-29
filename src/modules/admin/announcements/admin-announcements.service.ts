import { Injectable } from '@nestjs/common';
import { ErrorCode } from '../../../common/constants/error-codes';
import { ConflictError, NotFoundError } from '../../../common/errors/app.error';
import { paged } from '../../../common/swagger/zod-body';
import type { Prisma } from '../../../generated/prisma/client';
import { proposalRef } from '../approvals/admin-approvals.service';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import type { AdminActor } from '../core/admin-route.decorator';
import type {
  AnnouncementDto,
  AnnouncementEditDto,
  AnnouncementsQuery,
  AnnouncementSubmitDto,
} from './admin-announcements.schemas';

const rowSelect = {
  ref: true,
  category: true,
  titleVi: true,
  link: true,
  sendAt: true,
  status: true,
  authorId: true,
  createdAt: true,
  updatedAt: true,
  startedAt: true,
  finishedAt: true,
} as const satisfies Prisma.AdminAnnouncementSelect;
const detailSelect = {
  ...rowSelect,
  bodyVi: true,
  titleEn: true,
  bodyEn: true,
  approvalRef: true,
  revision: true,
} as const satisfies Prisma.AdminAnnouncementSelect;

export interface Figures {
  recipients: number;
  pushesAccepted: number;
  pushesFailed: number;
  pushesWaiting: number;
}

/**
 * Announcements to everyone who uses the app. One Super Admin writes, another
 * approves the exact text and time, and [AnnouncementSenderService] sends.
 */
@Injectable()
export class AdminAnnouncementsService {
  constructor(private readonly db: AdminDb) {}

  list(actor: AdminActor, query: AnnouncementsQuery) {
    const where = { status: query.status };
    return this.db.run(actor, { action: 'announcements.list' }, async (tx) => {
      const rows = await tx.adminAnnouncement.findMany({
        where,
        select: rowSelect,
        orderBy: [{ createdAt: 'desc' }, { ref: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const total = await tx.adminAnnouncement.count({
        where,
        select: { ref: true },
      });
      const waiting = await this.waiting(
        tx,
        rows.map((row) => row.ref),
      );
      const codes = await this.codes(
        tx,
        rows.map((row) => row.authorId),
      );
      return paged(
        rows.map(({ authorId, ...row }) => ({
          ...row,
          authorCode: codes.get(authorId) ?? null,
          pendingApproval: waiting.get(row.ref) ?? null,
        })),
        total.ref,
        query,
      );
    });
  }

  read(actor: AdminActor, ref: string) {
    return this.db.run(actor, entry('announcements.read', ref), (tx) =>
      this.detail(tx, ref),
    );
  }

  create(actor: AdminActor, dto: AnnouncementDto) {
    return this.db.run(
      actor,
      (result: { ref: string }) => entry('announcements.create', result.ref),
      async (tx) => {
        const [{ ref }] = await tx.$queryRaw<{ ref: string }[]>`
          INSERT INTO admin.announcements
            (category, title_vi, body_vi, title_en, body_en, link, send_at, author_id)
          VALUES (${dto.category}, ${dto.titleVi}, ${dto.bodyVi}, ${dto.titleEn},
            ${dto.bodyEn}, ${dto.link}, ${dto.sendAt}, ${actor.staffId}::uuid)
          RETURNING ref`;
        return this.detail(tx, ref);
      },
    );
  }

  /** A draft nobody is deciding on; the database refuses any other. */
  edit(actor: AdminActor, ref: string, dto: AnnouncementEditDto) {
    return this.db.run(actor, entry('announcements.edit', ref), async (tx) => {
      const changed = await tx.$executeRaw`
        UPDATE admin.announcements SET category = ${dto.category},
          title_vi = ${dto.titleVi}, body_vi = ${dto.bodyVi},
          title_en = ${dto.titleEn}, body_en = ${dto.bodyEn},
          link = ${dto.link}, send_at = ${dto.sendAt},
          revision = revision + 1, updated_at = now()
        WHERE ref = ${ref} AND revision = ${dto.revision}`;
      const now = await this.detail(tx, ref);
      if (!changed) {
        throw new ConflictError(
          'Bản nháp đã đổi hoặc đang chờ duyệt. Hãy tải lại',
          ErrorCode.STATE_CONFLICT,
        );
      }
      return now;
    });
  }

  submit(actor: AdminActor, ref: string, dto: AnnouncementSubmitDto) {
    return this.db.run(
      actor,
      entry('announcements.submit', ref),
      async (tx) => {
        const [{ result }] = await tx.$queryRaw<
          { result: { ref?: string; error?: string } }[]
        >`SELECT admin.submit_announcement(${ref}, ${dto.revision}::int,
            ${dto.clientRequestId}::uuid) AS result`;
        if (result.error === 'missing') missing();
        return { ref: proposalRef(result) };
      },
    );
  }

  cancel(actor: AdminActor, ref: string) {
    return this.db.run(
      actor,
      entry('announcements.cancel', ref),
      async (tx) => {
        const [{ done }] = await tx.$queryRaw<{ done: boolean }[]>`
          SELECT admin.cancel_announcement(${ref}) AS done`;
        const now = await this.detail(tx, ref);
        if (!done) {
          throw new ConflictError(
            'Thông báo này đã bắt đầu gửi hoặc đã kết thúc',
            ErrorCode.STATE_CONFLICT,
          );
        }
        return now;
      },
    );
  }

  private async detail(tx: AdminTx, ref: string) {
    const row = await tx.adminAnnouncement.findUnique({
      where: { ref },
      select: detailSelect,
    });
    if (!row) return missing();
    const { authorId, ...shown } = row;
    const pendingApproval = (await this.waiting(tx, [ref])).get(ref) ?? null;
    const [{ figures }] = await tx.$queryRaw<{ figures: Figures }[]>`
      SELECT admin.announcement_figures(${ref}) AS figures`;
    return {
      ...shown,
      authorCode: (await this.codes(tx, [authorId])).get(authorId) ?? null,
      pendingApproval,
      figures: row.startedAt ? figures : null,
      mayEdit: row.status === 'draft' && !pendingApproval,
      mayCancel: row.status === 'draft' || row.status === 'scheduled',
    };
  }

  /** The proposal that waits for an answer, by announcement. */
  private async waiting(tx: AdminTx, refs: string[]) {
    const rows = await tx.adminApproval.findMany({
      where: {
        kind: 'announcement',
        subjectRef: { in: refs },
        status: 'pending',
        expiresAt: { gt: new Date() },
      },
      select: { ref: true, subjectRef: true },
    });
    return new Map(rows.map((row) => [row.subjectRef, row.ref]));
  }

  private async codes(tx: AdminTx, ids: string[]) {
    const staff = await tx.adminStaff.findMany({
      where: { id: { in: ids } },
      select: { id: true, code: true },
    });
    return new Map(staff.map((member) => [member.id, member.code]));
  }
}

function entry(action: string, ref: string) {
  return { action, objectType: 'announcement', objectRef: ref };
}

function missing(): never {
  throw new NotFoundError('Không tìm thấy thông báo này');
}
