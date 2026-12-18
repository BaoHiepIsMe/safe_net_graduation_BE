import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { effectiveCareRecipientWhere } from '../families/care-scope.util';
import { ErrorCode } from '../../common/constants/error-codes';
import { DailyStatusRepository } from './daily-status.repository';
import { DailyStatusService } from './daily-status.service';

const live =
  process.env.RUN_DAILY_STATUS_READ_CHECK === 'true' &&
  !!process.env.DATABASE_URL;
(live ? describe : describe.skip)(
  'Daily Status read-only database check',
  () => {
    it('reads today and rejects an unrelated viewer without writing data', async () => {
      const url = new URL(process.env.DATABASE_URL!);
      url.searchParams.set('options', '-c default_transaction_read_only=on');
      const prisma = new PrismaService(
        new ConfigService({ database: { url: url.toString() } }),
      );
      try {
        await prisma.$connect();
        const target = await prisma.familyMember.findFirst({
          where: {
            status: 'accepted',
            family: { status: 'active' },
            ...effectiveCareRecipientWhere(),
          },
          select: { id: true, familyId: true, userId: true },
        });
        expect(target).not.toBeNull();
        if (!target) return;
        const service = new DailyStatusService(
          new DailyStatusRepository(prisma),
        );
        const report = await service.today(
          target.userId,
          target.familyId,
          target.id,
          'Asia/Ho_Chi_Minh',
        );
        expect(report.isLive).toBe(true);
        expect(report.familyId).toBe(target.familyId);
        expect(report.memberId).toBe(target.id);
        expect(report.locationSummary?.recordCount ?? 0).toBeGreaterThanOrEqual(
          0,
        );
        const rule = await prisma.phoneRule.findFirst({
          where: {
            familyId: target.familyId,
            memberId: target.id,
            isActive: true,
          },
          select: { dailyLimitMinutes: true },
        });
        if (report.phoneUsageLimit)
          expect(report.phoneUsageLimit.dailyLimitMinutes).toBe(
            rule?.dailyLimitMinutes ?? null,
          );
        await expect(
          service.today(
            '00000000-0000-4000-8000-000000000000',
            target.familyId,
            target.id,
            'Asia/Ho_Chi_Minh',
          ),
        ).rejects.toMatchObject({ code: ErrorCode.DAILY_STATUS_ACCESS_DENIED });
      } finally {
        await prisma.$disconnect();
      }
    }, 45000);
  },
);
