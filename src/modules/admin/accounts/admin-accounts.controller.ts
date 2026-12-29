import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  NotFoundError,
  ValidationError,
} from '../../../common/errors/app.error';
import { normalizedPhoneNumberSchema } from '../../../common/schemas/profile.schema';
import {
  ApiZodBody,
  ApiZodQuery,
  paged,
  pageQuery,
  refSchema,
  zod,
} from '../../../common/swagger/zod-body';
import { Prisma } from '../../../generated/prisma/client';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import { requireQuota } from '../core/admin-quota';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';

const accountRef = refSchema('TK');
const caseRef = z.string().regex(/^(HT|SC)-[2-9A-HJKMNP-Z]{6,16}$/);
const listQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(['active', 'pending_deletion', 'deleted']).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  sort: z.enum(['newest', 'oldest']).default('newest'),
});
/**
 * In the body, never the address: nothing searched for reaches a log. Only a
 * Super Admin may leave the case out.
 */
const searchBody = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('ref'), value: accountRef }),
  z.strictObject({
    by: z.literal('email'),
    value: z.string().trim().toLowerCase().pipe(z.email().max(150)),
    caseRef: caseRef.optional(),
  }),
  z.strictObject({
    by: z.literal('phone'),
    value: z
      .string()
      .trim()
      .transform((phone) => phone.replace(/^0/, '+84'))
      .pipe(normalizedPhoneNumberSchema),
    caseRef: caseRef.optional(),
  }),
]);
const guidanceBody = z.strictObject({
  caseRef,
  guidance: z.enum(['verify_email', 'recovery_guide']),
});

/** Per staff member; a refused search counts too. */
const SEARCHES_AN_HOUR = 30;
const GUIDES_A_DAY = 20;

export interface VisibleAccount {
  ref: string;
  email: string | null;
  emailVerified: boolean;
  phone: string | null;
  phoneVerified: boolean;
  status: string;
  createdOn: Date;
  deletionRequestedOn: Date | null;
  deletionDueOn: Date | null;
  deletionOverdue: boolean;
}

const columns = Prisma.sql`ref, email, email_verified AS "emailVerified",
  phone, phone_verified AS "phoneVerified", status, created_on AS "createdOn",
  deletion_requested_on AS "deletionRequestedOn",
  deletion_due_on AS "deletionDueOn", deletion_overdue AS "deletionOverdue"`;

/**
 * Accounts as masked rows of a view that holds only the caller's cases. The
 * portal cannot read the profile behind a row.
 */
@Injectable()
export class AdminAccountsService {
  constructor(private readonly db: AdminDb) {}

  list(actor: AdminActor, query: z.infer<typeof listQuery>) {
    const where = Prisma.join(
      [
        Prisma.sql`true`,
        ...(query.status ? [Prisma.sql`status = ${query.status}`] : []),
        ...(query.from ? [Prisma.sql`created_on >= ${query.from}::date`] : []),
        ...(query.to ? [Prisma.sql`created_on <= ${query.to}::date`] : []),
      ],
      ' AND ',
    );
    const order =
      query.sort === 'oldest'
        ? Prisma.sql`created_on ASC, ref`
        : Prisma.sql`created_on DESC, ref`;
    return this.db.run(actor, { action: 'accounts.list' }, async (tx) => {
      const data = await tx.$queryRaw<VisibleAccount[]>`
        SELECT ${columns} FROM admin.visible_accounts WHERE ${where}
        ORDER BY ${order} LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`;
      const [{ total }] = await tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM admin.visible_accounts WHERE ${where}`;
      return paged(data, total, query);
    });
  }

  /** The same answer for "does not exist" and "not one of your cases". */
  async search(actor: AdminActor, dto: z.infer<typeof searchBody>) {
    const action = 'accounts.search';
    const reasonCode = `by_${dto.by}`;
    const forCase = dto.by === 'ref' ? null : (dto.caseRef ?? null);
    if (dto.by !== 'ref' && !forCase && actor.role !== 'super_admin') {
      throw new ValidationError(undefined, 'Hãy nhập mã vụ việc bạn đang giữ');
    }
    return this.db.run(
      actor,
      { action, reasonCode, caseRef: forCase },
      async (tx) => {
        await requireQuota(tx, actor, action, SEARCHES_AN_HOUR, '1 hour');
        let ref: string | null = dto.value;
        if (dto.by !== 'ref') {
          const [match] = await tx.$queryRaw<{ ref: string | null }[]>`
            SELECT admin.match_account(${forCase}, ${dto.by}, ${dto.value}) AS ref`;
          ref = match.ref;
        }
        return this.find(tx, ref);
      },
    );
  }

  read(actor: AdminActor, ref: string) {
    return this.db.run(
      actor,
      { action: 'accounts.read', objectType: 'account', objectRef: ref },
      async (tx) => {
        const account = await this.find(tx, ref);
        // Each of the two holds only the cases the caller may handle.
        const latest = { orderBy: { createdAt: 'desc' }, take: 20 } as const;
        const cases = await tx.supportTicket.findMany({
          where: { accountRef: ref },
          select: { ref: true, category: true, status: true, createdAt: true },
          ...latest,
        });
        const incidents = await tx.adminIncident.findMany({
          where: { accountRef: ref },
          select: { ref: true, kind: true, status: true, createdAt: true },
          ...latest,
        });
        return { ...account, cases, incidents };
      },
    );
  }

  /** Whether anything was sent stays unsaid: that would tell on the account. */
  async sendGuidance(
    actor: AdminActor,
    ref: string,
    dto: z.infer<typeof guidanceBody>,
  ) {
    const action = 'accounts.send_guidance';
    await this.db.run(
      actor,
      {
        action,
        objectType: 'account',
        objectRef: ref,
        caseRef: dto.caseRef,
        reasonCode: dto.guidance,
      },
      async (tx) => {
        await requireQuota(tx, actor, action, GUIDES_A_DAY, '1 day');
        const ticket = await tx.supportTicket.findFirst({
          where: { ref: dto.caseRef, accountRef: ref },
          select: { ref: true },
        });
        const [queued] = ticket
          ? await tx.$queryRaw<{ found: boolean }[]>`
              SELECT admin.queue_guidance(${dto.caseRef}, ${dto.guidance}) AS found`
          : [];
        if (!queued?.found) this.missing();
      },
    );
    return { accepted: true };
  }

  deletionRequests(actor: AdminActor, page: { page: number; limit: number }) {
    return this.db.run(actor, { action: 'deletions.read' }, async (tx) => {
      const data = await tx.$queryRaw<
        Pick<
          VisibleAccount,
          'ref' | 'deletionRequestedOn' | 'deletionDueOn' | 'deletionOverdue'
        >[]
      >`
        SELECT ref, deletion_requested_on AS "deletionRequestedOn",
          deletion_due_on AS "deletionDueOn", deletion_overdue AS "deletionOverdue"
        FROM admin.visible_accounts WHERE status = 'pending_deletion'
        ORDER BY deletion_due_on, ref
        LIMIT ${page.limit} OFFSET ${(page.page - 1) * page.limit}`;
      const [{ total }] = await tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM admin.visible_accounts
        WHERE status = 'pending_deletion'`;
      return paged(
        data.map(({ deletionOverdue, ...row }) => ({
          ...row,
          status: deletionOverdue ? 'retrying' : 'waiting',
          errorCode: deletionOverdue ? 'ERASURE_DELAYED' : null,
        })),
        total,
        page,
      );
    });
  }

  private async find(tx: AdminTx, ref: string | null) {
    const [account] = await tx.$queryRaw<VisibleAccount[]>`
      SELECT ${columns} FROM admin.visible_accounts WHERE ref = ${ref}`;
    return account ?? this.missing();
  }

  private missing(): never {
    throw new NotFoundError('Không tìm thấy tài khoản trong phạm vi của bạn');
  }
}

@ApiTags('Admin: accounts')
@Controller('admin/accounts')
export class AdminAccountsController {
  constructor(private readonly accounts: AdminAccountsService) {}

  @AdminRoute('accounts.read_masked')
  @Get()
  @ApiOperation({ summary: 'Tài khoản thuộc vụ việc được giao, đã che' })
  @ApiZodQuery(listQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(listQuery)) query: z.infer<typeof listQuery>,
  ) {
    return this.accounts.list(actor, query);
  }

  @AdminRoute('accounts.search')
  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tra cứu chính xác trong phạm vi được giao' })
  search(
    @Actor() actor: AdminActor,
    @Body(zod(searchBody)) dto: z.infer<typeof searchBody>,
  ) {
    return this.accounts.search(actor, dto);
  }

  @AdminRoute('accounts.read_masked')
  @Get(':ref')
  @ApiOperation({ summary: 'Một tài khoản trong phạm vi, đã che' })
  read(@Actor() actor: AdminActor, @Param('ref', zod(accountRef)) ref: string) {
    return this.accounts.read(actor, ref);
  }

  @AdminRoute('accounts.send_guidance')
  @Post(':ref/guidance')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Gửi hướng dẫn đến email đã lưu của tài khoản' })
  @ApiZodBody(guidanceBody)
  sendGuidance(
    @Actor() actor: AdminActor,
    @Param('ref', zod(accountRef)) ref: string,
    @Body(zod(guidanceBody)) dto: z.infer<typeof guidanceBody>,
  ) {
    return this.accounts.sendGuidance(actor, ref, dto);
  }
}

const deletionsQuery = z.strictObject(pageQuery);

@ApiTags('Admin: accounts')
@Controller('admin/deletion-requests')
export class AdminDeletionRequestsController {
  constructor(private readonly accounts: AdminAccountsService) {}

  @AdminRoute('deletions.read')
  @Get()
  @ApiOperation({ summary: 'Tài khoản chờ xóa trong phạm vi, chỉ đọc' })
  @ApiZodQuery(deletionsQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(deletionsQuery)) query: z.infer<typeof deletionsQuery>,
  ) {
    return this.accounts.deletionRequests(actor, query);
  }
}
