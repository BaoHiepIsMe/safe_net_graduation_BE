import {
  Body,
  Controller,
  Get,
  Injectable,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ErrorCode } from '../../../common/constants/error-codes';
import { ConflictError, NotFoundError } from '../../../common/errors/app.error';
import {
  ApiZodBody,
  ApiZodQuery,
  paged,
  pageQuery,
  refSchema,
  zod,
} from '../../../common/swagger/zod-body';
import { AdminDb, type AdminTx } from '../core/admin-db.service';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';
import { ratingStatistics, type RatingTotals } from './rating-statistics';

const STATUSES = ['new', 'reviewing', 'done'] as const;
const PERIOD_DAYS = { all: null, '90d': 90, '30d': 30, '7d': 7 } as const;
type Period = keyof typeof PERIOD_DAYS;

const summaryQuery = z.strictObject({
  period: z.enum(['all', '90d', '30d', '7d']).default('all'),
});
const commentsQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(STATUSES).optional(),
});
const statusBody = z.strictObject({
  from: z.enum(STATUSES),
  status: z.enum(STATUSES),
});
const feedbackRef = refSchema('PH');

@Injectable()
export class AdminRatingsService {
  constructor(
    private readonly db: AdminDb,
    private readonly config: ConfigService,
  ) {}

  summary(actor: AdminActor, period: Period) {
    return this.db.run(actor, { action: 'ratings.read_summary' }, (tx) =>
      this.readSummary(tx, period),
    );
  }

  /** Current ratings only: an edit moves a rating to the day of the edit. */
  async readSummary(tx: AdminTx, period: Period, now = new Date()) {
    const min = this.config.get<number>('admin.statsMinGroup') ?? 1;
    const days = PERIOD_DAYS[period];
    const read = async (since: Date | null) => {
      const [row] = await tx.$queryRaw<{ totals: RatingTotals }[]>`
        SELECT admin.rating_totals(${since}, ${days ? 'week' : 'month'}) AS totals`;
      return row.totals;
    };
    const since = days && new Date(now.getTime() - days * 24 * 60 * 60_000);
    const totals = await read(since || null);
    const all = since ? await read(null) : undefined;
    return {
      period,
      bucket: days ? ('week' as const) : ('month' as const),
      timeZone: 'Asia/Ho_Chi_Minh',
      updatedAt: now,
      ...ratingStatistics(totals, min, all),
    };
  }

  /** No stars, author or time: together they could name someone. */
  comments(actor: AdminActor, query: z.infer<typeof commentsQuery>) {
    const where = { status: query.status };
    return this.db.run(
      actor,
      { action: 'ratings.read_comments' },
      async (tx) => {
        const data = await tx.adminRatingFeedback.findMany({
          where,
          select: { ref: true, comment: true, status: true },
          orderBy: { ref: 'asc' },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        });
        // The rows' own policy limits both to what is assigned to the caller.
        const total = await tx.adminRatingFeedback.count({
          where,
          select: { ref: true },
        });
        return paged(data, total.ref, query);
      },
    );
  }

  setStatus(actor: AdminActor, ref: string, dto: z.infer<typeof statusBody>) {
    return this.db.run(
      actor,
      {
        action: 'ratings.update_status',
        objectType: 'rating_feedback',
        objectRef: ref,
        reasonCode: dto.status,
      },
      async (tx) => {
        const row = await tx.adminRatingFeedback.findUnique({
          where: { ref },
          select: { status: true },
        });
        if (!row) {
          throw new NotFoundError(
            'Không tìm thấy phản hồi trong phạm vi của bạn',
          );
        }
        const { count } = await tx.adminRatingFeedback.updateMany({
          where: { ref, status: dto.from },
          data: { status: dto.status, updatedAt: new Date() },
        });
        if (!count) {
          throw new ConflictError(
            'Phản hồi vừa được cập nhật. Hãy tải lại',
            ErrorCode.STATE_CONFLICT,
          );
        }
        return { ref, status: dto.status };
      },
    );
  }
}

@ApiTags('Admin: ratings')
@Controller('admin/ratings')
export class AdminRatingsController {
  constructor(private readonly ratings: AdminRatingsService) {}

  @AdminRoute('ratings.read_summary')
  @Get('summary')
  @ApiOperation({ summary: 'Thống kê đánh giá hiện còn, không có người chấm' })
  @ApiZodQuery(summaryQuery)
  summary(
    @Actor() actor: AdminActor,
    @Query(zod(summaryQuery)) query: z.infer<typeof summaryQuery>,
  ) {
    return this.ratings.summary(actor, query.period);
  }

  @AdminRoute('ratings.read_assigned_redacted')
  @Get('comments')
  @ApiOperation({ summary: 'Nhận xét đã lọc được giao cho nhân viên' })
  @ApiZodQuery(commentsQuery)
  comments(
    @Actor() actor: AdminActor,
    @Query(zod(commentsQuery)) query: z.infer<typeof commentsQuery>,
  ) {
    return this.ratings.comments(actor, query);
  }

  @AdminRoute('ratings.update_status')
  @Patch('comments/:ref/status')
  @ApiOperation({
    summary: 'Đổi trạng thái xử lý, không đổi nội dung hay điểm',
  })
  @ApiZodBody(statusBody)
  setStatus(
    @Actor() actor: AdminActor,
    @Param('ref', zod(feedbackRef)) ref: string,
    @Body(zod(statusBody)) dto: z.infer<typeof statusBody>,
  ) {
    return this.ratings.setStatus(actor, ref, dto);
  }
}
