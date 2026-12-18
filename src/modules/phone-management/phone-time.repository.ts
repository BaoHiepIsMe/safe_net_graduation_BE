import { Injectable } from '@nestjs/common';
import { isMinor } from '../../common/utils/age.util';
import {
  ForbiddenError,
  NotFoundError,
  ConflictError,
} from '../../common/errors/app.error';
import { ErrorCode } from '../../common/constants/error-codes';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { isWithinHiredScope } from '../families/care-scope.util';
import { createOnce } from '../notifications/source-notifications';
import { PhoneManagementRepository } from './phone-management.repository';
import { phoneDay, phoneLimitStage } from './phone-time.util';

const requestSelect = {
  id: true,
  clientRequestId: true,
  userId: true,
  familyId: true,
  memberId: true,
  minutes: true,
  status: true,
  reason: true,
  day: true,
  expiresAt: true,
  createdAt: true,
  decidedAt: true,
  decidedBy: true,
  user: { select: { fullName: true } },
  decider: { select: { fullName: true } },
} as const;
type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class PhoneTimeRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly phones: PhoneManagementRepository,
  ) {}

  async effectiveRules<
    T extends { memberId: string; dailyLimitMinutes: number | null },
  >(userId: string, rules: T[], now = new Date()) {
    const day = phoneDay(now);
    const approved = await this.prisma.phoneTimeRequest.groupBy({
      by: ['memberId'],
      where: {
        userId,
        memberId: { in: rules.map((r) => r.memberId) },
        day: day.date,
        status: 'approved',
      },
      _sum: { minutes: true },
    });
    return rules.map((r) => ({
      ...r,
      extraMinutes:
        approved.find((a) => a.memberId === r.memberId)?._sum.minutes ?? 0,
      extraExpiresAt: day.end,
    }));
  }

  private async ownRules(userId: string, tx: Db) {
    return tx.phoneRule.findMany({
      where: {
        isActive: true,
        dailyLimitMinutes: { not: null },
        member: {
          userId,
          status: 'accepted',
          family: { status: 'active' },
          profile: { dateOfBirth: { not: null } },
        },
      },
      select: {
        id: true,
        familyId: true,
        memberId: true,
        dailyLimitMinutes: true,
        member: { select: { profile: { select: { dateOfBirth: true } } } },
      },
    });
  }

  private async eligibleRules(userId: string, tx: Db, now: Date) {
    return (await this.ownRules(userId, tx)).filter((r) =>
      isMinor(r.member.profile.dateOfBirth, now),
    );
  }

  private async reviewers(familyId: string, memberId: string, tx: Db) {
    const members = await tx.familyMember.findMany({
      where: {
        familyId,
        status: 'accepted',
        canManageCare: true,
        family: { status: 'active' },
      },
      select: {
        id: true,
        userId: true,
        isHired: true,
        careScopes: { select: { targetMemberId: true } },
        family: { select: { ownerUserId: true } },
        profile: { select: { dateOfBirth: true } },
      },
    });
    return members
      .filter(
        (m) =>
          !isMinor(m.profile.dateOfBirth) && isWithinHiredScope(m, memberId),
      )
      .map((m) => m.userId);
  }

  async status(userId: string, now = new Date()) {
    const day = phoneDay(now);
    const [rules, requests] = await Promise.all([
      this.eligibleRules(userId, this.prisma, now),
      this.prisma.phoneTimeRequest.findMany({
        where: { userId, day: day.date },
        select: requestSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      }),
    ]);
    return {
      canRequest: rules.length > 0,
      requests: requests.map((r) => this.map(r, false, now)),
    };
  }

  async get(userId: string, id: string, now = new Date()) {
    const row = await this.prisma.phoneTimeRequest.findUnique({
      where: { id },
      select: requestSelect,
    });
    if (!row)
      throw new NotFoundError(
        'Không tìm thấy yêu cầu',
        ErrorCode.RESOURCE_NOT_FOUND,
      );
    const allowed =
      row.userId !== userId &&
      (await this.phones.hasManagerTarget(userId, row.familyId, row.memberId));
    if (row.userId !== userId && !allowed)
      throw new NotFoundError(
        'Không tìm thấy yêu cầu',
        ErrorCode.RESOURCE_NOT_FOUND,
      );
    return this.map(row, Boolean(allowed), now);
  }

  async request(userId: string, clientRequestId: string, now = new Date()) {
    return this.serial(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`phone-time:${userId}`},0))`,
      );
      const day = phoneDay(now);
      const rules = await this.eligibleRules(userId, tx, now);
      if (!rules.length)
        throw new ForbiddenError(
          'Không có giới hạn dùng máy đang áp dụng',
          ErrorCode.ACCESS_DENIED,
        );
      const existing = await tx.phoneTimeRequest.findUnique({
        where: { userId_clientRequestId: { userId, clientRequestId } },
        select: requestSelect,
      });
      if (existing)
        return { request: this.map(existing, false, now), notifications: [] };
      const pending = await tx.phoneTimeRequest.findFirst({
        where: { userId, day: day.date, status: 'pending' },
        select: requestSelect,
      });
      if (pending)
        return { request: this.map(pending, false, now), notifications: [] };
      const effective = await this.effectiveRulesInTx(userId, rules, tx, now);
      effective.sort(
        (a, b) =>
          a.dailyLimitMinutes! +
            a.extraMinutes -
            (b.dailyLimitMinutes! + b.extraMinutes) || a.id.localeCompare(b.id),
      );
      const target = effective[0];
      const recipients = (
        await this.reviewers(target.familyId, target.memberId, tx)
      ).filter((id) => id !== userId);
      if (!recipients.length)
        throw new ConflictError(
          'Chưa có người quản lý có thể duyệt',
          ErrorCode.PHONE_TIME_REQUEST_CLOSED,
        );
      const request = await tx.phoneTimeRequest.create({
        data: {
          userId,
          clientRequestId,
          familyId: target.familyId,
          memberId: target.memberId,
          minutes: 15,
          day: day.date,
          expiresAt: day.end,
        },
        select: requestSelect,
      });
      const name = request.user.fullName ?? 'Thành viên';
      const notifications = await createOnce(tx, recipients, {
        familyId: target.familyId,
        senderUserId: userId,
        type: 'phone_time_request',
        source: 'phone_time_request',
        sourceId: request.id,
        title: `${name} xin thêm 15 phút`,
        message:
          'Yêu cầu thêm thời gian dùng máy trong hôm nay. Giờ đi ngủ vẫn giữ nguyên.',
        english: {
          title: `${name} requested 15 more minutes`,
          message:
            'Extra screen time for today only. Bedtime remains unchanged.',
        },
        metadata: { requestId: request.id, memberId: request.memberId },
      });
      return { request: this.map(request, false, now), notifications };
    });
  }

  async decide(
    actorId: string,
    id: string,
    approve: boolean,
    reason: string | undefined,
    now = new Date(),
  ) {
    return this.serial(async (tx) => {
      const row = await tx.phoneTimeRequest.findUnique({
        where: { id },
        select: requestSelect,
      });
      if (
        !row ||
        !(await this.phones.hasManagerTarget(
          actorId,
          row.familyId,
          row.memberId,
          tx,
        ))
      )
        throw new NotFoundError(
          'Không tìm thấy yêu cầu',
          ErrorCode.RESOURCE_NOT_FOUND,
        );
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`phone-time:${row.userId}`},0))`,
      );
      if (row.status !== 'pending' || row.expiresAt <= now)
        throw new ConflictError(
          'Yêu cầu đã xử lý hoặc hết hạn',
          ErrorCode.PHONE_TIME_REQUEST_CLOSED,
        );
      const rule = await tx.phoneRule.findFirst({
        where: {
          memberId: row.memberId,
          isActive: true,
          dailyLimitMinutes: { not: null },
        },
        select: { id: true },
      });
      if (!rule)
        throw new ConflictError(
          'Giới hạn dùng máy không còn áp dụng',
          ErrorCode.PHONE_TIME_REQUEST_CLOSED,
        );
      const result = await tx.phoneTimeRequest.updateMany({
        where: { id, status: 'pending', expiresAt: { gt: now } },
        data: {
          status: approve ? 'approved' : 'rejected',
          reason: approve ? null : reason?.trim() || null,
          decidedBy: actorId,
          decidedAt: now,
          updatedAt: now,
        },
      });
      if (result.count !== 1)
        throw new ConflictError(
          'Yêu cầu đã được xử lý',
          ErrorCode.PHONE_TIME_REQUEST_CLOSED,
        );
      const request = await tx.phoneTimeRequest.findUniqueOrThrow({
        where: { id },
        select: requestSelect,
      });
      const notifications = await createOnce(tx, [row.userId], {
        familyId: row.familyId,
        senderUserId: actorId,
        type: 'phone_time_decided',
        source: 'phone_time_decided',
        sourceId: id,
        title: approve
          ? 'Đã duyệt thêm 15 phút'
          : 'Yêu cầu thêm giờ bị từ chối',
        message: approve
          ? 'Bạn được thêm 15 phút hôm nay; giờ đi ngủ vẫn giữ nguyên.'
          : reason?.trim() || 'Người quản lý chưa đồng ý thêm thời gian.',
        english: {
          title: approve ? '15 extra minutes approved' : 'Extra time declined',
          message: approve
            ? '15 more minutes today. Bedtime stays the same.'
            : 'Your manager declined this request.',
        },
        metadata: { requestId: id, decision: request.status },
      });
      return { request: this.map(request, false, now), notifications };
    });
  }

  async limitNotifications(userId: string, memberId: string, now = new Date()) {
    return this.serial(async (tx) => {
      const day = phoneDay(now);
      const rules = await this.eligibleRules(userId, tx, now);
      const target = rules.find((r) => r.memberId === memberId);
      if (!target) return [];
      const [rule] = await this.effectiveRulesInTx(userId, [target], tx, now);
      const usage = await tx.phoneUsageLog.findMany({
        where: {
          memberId,
          startedAt: { lt: day.end },
          endedAt: { gt: day.start },
        },
        select: { startedAt: true, endedAt: true, durationSeconds: true },
      });
      if (!usage.length) return [];
      const used = usage.reduce((sum, r) => {
        const duration = r.endedAt.getTime() - r.startedAt.getTime();
        const overlap = Math.max(
          0,
          Math.min(r.endedAt.getTime(), day.end.getTime()) -
            Math.max(r.startedAt.getTime(), day.start.getTime()),
        );
        return (
          sum +
          (duration > 0
            ? Math.floor((r.durationSeconds * overlap) / duration)
            : 0)
        );
      }, 0);
      const stage = phoneLimitStage(
        used,
        rule.dailyLimitMinutes! + rule.extraMinutes,
      );
      if (!stage) return [];
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`phone-notice:${memberId}:${day.key}:${stage}`},0))`,
      );
      return createOnce(tx, [userId], {
        familyId: rule.familyId,
        senderUserId: null,
        type: 'phone_time_limit',
        source: `phone_time_${stage}:${day.key}`,
        sourceId: memberId,
        title:
          stage === 'near'
            ? 'Sắp hết thời gian dùng máy'
            : 'Đã hết thời gian dùng máy',
        message:
          stage === 'near'
            ? 'Bạn còn tối đa 15 phút theo dữ liệu máy đã báo cáo.'
            : 'Bạn đã dùng hết giới hạn hôm nay theo dữ liệu máy đã báo cáo.',
        english: {
          title:
            stage === 'near'
              ? 'Screen time is nearly over'
              : 'Screen time limit reached',
          message: 'Open SafeNet to view today’s usage and request more time.',
        },
        metadata: { memberId, action: stage },
      });
    });
  }

  private async effectiveRulesInTx<T extends { memberId: string }>(
    userId: string,
    rules: T[],
    tx: Db,
    now: Date,
  ) {
    const approved = await tx.phoneTimeRequest.groupBy({
      by: ['memberId'],
      where: {
        userId,
        memberId: { in: rules.map((r) => r.memberId) },
        day: phoneDay(now).date,
        status: 'approved',
      },
      _sum: { minutes: true },
    });
    return rules.map((r) => ({
      ...r,
      extraMinutes:
        approved.find((a) => a.memberId === r.memberId)?._sum.minutes ?? 0,
    }));
  }

  private map(
    row: Prisma.PhoneTimeRequestGetPayload<{ select: typeof requestSelect }>,
    canDecide: boolean,
    now: Date,
  ) {
    return {
      id: row.id,
      memberId: row.memberId,
      familyId: row.familyId,
      memberName: row.user.fullName,
      minutes: row.minutes,
      status:
        row.status === 'pending' && row.expiresAt <= now
          ? 'expired'
          : row.status,
      reason: row.reason,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
      decidedByName: row.decider?.fullName ?? null,
      canDecide: canDecide && row.status === 'pending' && row.expiresAt > now,
    };
  }

  private async serial<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (
          attempt < 2 &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2034', 'P2002'].includes(error.code)
        )
          continue;
        throw error;
      }
    }
  }
}
