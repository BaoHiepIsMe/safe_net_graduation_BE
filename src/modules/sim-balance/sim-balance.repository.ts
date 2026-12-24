import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  SIM_BALANCE_FAILED_DAYS_ALERT,
  SimBalanceSource,
  SimBalanceStatus,
} from './sim-balance.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

export const safeSimBalanceSelect = {
  id: true,
  checkedOn: true,
  checkedAt: true,
  simSlot: true,
  carrierName: true,
  ussdCode: true,
  status: true,
  balanceVnd: true,
  source: true,
  updatedAt: true,
} as const;

@Injectable()
export class SimBalanceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async ownsActiveDevice(userId: string, id: string) {
    return !!(await this.prisma.device.findFirst({
      where: { userId, id, isActive: true },
      select: { id: true },
    }));
  }

  /**
   * One row per user and day: a later check the same morning (a retry that
   * worked) replaces the earlier one.
   */
  recordCheck(
    userId: string,
    input: {
      checkedOn: Date;
      deviceId?: string;
      checkedAt?: Date;
      simSlot?: number;
      carrierName?: string;
      ussdCode?: string;
      status: SimBalanceStatus;
      balanceVnd: number | null;
      source: SimBalanceSource | null;
      /** Digit-masked reply when it could not be read; never returned. */
      ussdShape: string | null;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (input.deviceId) {
        const device = await tx.device.findFirst({
          where: { id: input.deviceId, userId, isActive: true },
          select: { id: true },
        });
        if (!device) return { outcome: 'invalid_device' as const };
      }
      const data = {
        checkedAt: input.checkedAt ?? null,
        simSlot: input.simSlot ?? null,
        carrierName: input.carrierName ?? null,
        ussdCode: input.ussdCode ?? null,
        deviceId: input.deviceId ?? null,
        status: input.status,
        balanceVnd: input.balanceVnd,
        source: input.source,
        ussdShape: input.ussdShape,
      };
      const check = await tx.simBalanceCheck.upsert({
        where: {
          userId_checkedOn: { userId, checkedOn: input.checkedOn },
        },
        create: { userId, checkedOn: input.checkedOn, ...data },
        update: { ...data, updatedAt: new Date() },
        select: safeSimBalanceSelect,
      });
      // Failed mornings in a row, ending today.
      const recent = await tx.simBalanceCheck.findMany({
        where: {
          userId,
          checkedOn: {
            gte: new Date(
              input.checkedOn.getTime() -
                (SIM_BALANCE_FAILED_DAYS_ALERT - 1) * DAY_MS,
            ),
            lte: input.checkedOn,
          },
        },
        select: { status: true },
      });
      const failedStreak =
        recent.length === SIM_BALANCE_FAILED_DAYS_ALERT &&
        recent.every((row) => row.status === 'failed');
      return { outcome: 'recorded' as const, check, failedStreak };
    });
  }
}
