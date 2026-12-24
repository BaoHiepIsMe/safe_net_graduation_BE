import { Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import { NotFoundError } from '../../common/errors/app.error';
import { NotificationsService } from '../notifications/notifications.service';
import { ReportSimBalanceDto } from './dto/sim-balance.dto';
import { SimBalanceAiService } from './sim-balance-ai.service';
import {
  SIM_BALANCE_LOW_THRESHOLD_VND,
  SimBalanceSource,
  SimBalanceStatus,
} from './sim-balance.constants';
import { SimBalanceRepository } from './sim-balance.repository';
import { parseBalanceByRegex, ussdShape } from './ussd-balance.parser';

/**
 * The phone's morning prepaid balance check (plan 2.1 / lớp D). The phone
 * never checks the balance at SOS time; this only warns ahead so the family
 * can top up before SMS and calls are needed.
 */
@Injectable()
export class SimBalanceService {
  private readonly logger = new Logger(SimBalanceService.name);

  constructor(
    private readonly repository: SimBalanceRepository,
    private readonly ai: SimBalanceAiService,
    private readonly notifications: NotificationsService,
  ) {}

  async report(userId: string, dto: ReportSimBalanceDto) {
    if (
      dto.deviceId &&
      !(await this.repository.ownsActiveDevice(userId, dto.deviceId))
    ) {
      throw new NotFoundError('Device not found', ErrorCode.DEVICE_NOT_FOUND);
    }
    const reading = await this.read(dto);
    const status: SimBalanceStatus =
      reading === null
        ? 'failed'
        : reading.balanceVnd < SIM_BALANCE_LOW_THRESHOLD_VND
          ? 'low'
          : 'ok';
    const result = await this.repository.recordCheck(userId, {
      checkedOn: dto.checkedOn,
      deviceId: dto.deviceId,
      checkedAt: dto.checkedAt,
      simSlot: dto.simSlot,
      carrierName: dto.carrierName,
      ussdCode: dto.ussdCode,
      status,
      balanceVnd: reading?.balanceVnd ?? null,
      source: reading?.source ?? null,
      // Only an unreadable reply is kept, and only its shape.
      ussdShape:
        status === 'failed' && dto.ussdText ? ussdShape(dto.ussdText) : null,
    });
    if (result.outcome === 'invalid_device') {
      throw new NotFoundError('Device not found', ErrorCode.DEVICE_NOT_FOUND);
    }
    const alert =
      status === 'low' || (status === 'failed' && result.failedStreak);
    if (alert) {
      try {
        await this.notifications.processSimBalanceCheck(result.check.id);
      } catch {
        this.logger.warn('SIM balance notification failed');
      }
    }
    return {
      id: result.check.id,
      checkedOn: result.check.checkedOn.toISOString().slice(0, 10),
      status: result.check.status,
      balanceVnd: result.check.balanceVnd,
      source: result.check.source,
      expiresAt: reading?.expiresAt ?? null,
      thresholdVnd: SIM_BALANCE_LOW_THRESHOLD_VND,
      alerted: alert,
    };
  }

  private async read(dto: ReportSimBalanceDto): Promise<{
    balanceVnd: number;
    expiresAt: string | null;
    source: SimBalanceSource;
  } | null> {
    if (dto.balanceVnd !== undefined) {
      return { balanceVnd: dto.balanceVnd, expiresAt: null, source: 'regex' };
    }
    if (!dto.ussdText) return null;
    const byRegex = parseBalanceByRegex(dto.ussdText);
    if (byRegex) return { ...byRegex, source: 'regex' };
    const byAi = await this.ai.extract(dto.ussdText);
    return byAi ? { ...byAi, source: 'ai' } : null;
  }
}
