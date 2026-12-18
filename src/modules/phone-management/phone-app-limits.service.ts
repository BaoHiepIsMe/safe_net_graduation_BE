import { Injectable } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/app.error';
import type { UpsertPhoneAppLimitDto } from './dto/phone-app-limit.dto';
import { PHONE_APP_LIMIT_MAX } from './phone-management.constants';
import { PhoneManagementRepository } from './phone-management.repository';

/**
 * Per-app limits (Figma 272-416): a manager caps one app on a child's phone
 * by minutes a day and/or a local time after which it stays closed until
 * midnight. The phone pulls them and blocks the app itself.
 */
@Injectable()
export class PhoneAppLimitsService {
  constructor(private readonly repository: PhoneManagementRepository) {}

  async listAppLimits(userId: string, familyId: string, memberId: string) {
    const result = await this.repository.listAppLimits(
      userId,
      familyId,
      memberId,
    );
    if (result.outcome === 'forbidden') this.denied();
    return result.limits.map(this.mapLimit);
  }

  async upsertAppLimit(
    userId: string,
    familyId: string,
    memberId: string,
    appPackage: string,
    dto: UpsertPhoneAppLimitDto,
  ) {
    const result = await this.repository.upsertAppLimit(
      userId,
      familyId,
      memberId,
      appPackage,
      {
        appName: dto.appName,
        dailyLimitMinutes: dto.dailyLimitMinutes,
        lockAfter:
          dto.lockAfter === null ? null : this.parseTime(dto.lockAfter),
      },
    );
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'too_many') {
      throw new BusinessRuleError(
        ErrorCode.PHONE_RULE_INVALID_CONFIGURATION,
        `Chỉ đặt giới hạn được cho tối đa ${PHONE_APP_LIMIT_MAX} ứng dụng`,
      );
    }
    return this.mapLimit(result.limit);
  }

  async deactivateAppLimit(
    userId: string,
    familyId: string,
    memberId: string,
    appPackage: string,
  ) {
    const result = await this.repository.deactivateAppLimit(
      userId,
      familyId,
      memberId,
      appPackage,
    );
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'not_found') {
      throw new NotFoundError(
        'Không tìm thấy giới hạn cho ứng dụng này',
        ErrorCode.PHONE_RULE_NOT_FOUND,
      );
    }
  }

  async listOwnAppLimits(userId: string) {
    const limits = await this.repository.listOwnAppLimits(userId);
    return limits.map(this.mapLimit);
  }

  private mapLimit = (row: {
    id: string;
    familyId: string;
    memberId: string;
    appPackage: string;
    appName: string | null;
    dailyLimitMinutes: number | null;
    lockAfter: Date | null;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) => ({
    id: row.id,
    familyId: row.familyId,
    memberId: row.memberId,
    appPackage: row.appPackage,
    appName: row.appName,
    dailyLimitMinutes: row.dailyLimitMinutes,
    lockAfter: row.lockAfter ? row.lockAfter.toISOString().slice(11, 16) : null,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  private parseTime(value: string) {
    return new Date(`1970-01-01T${value}:00.000Z`);
  }

  private denied(): never {
    throw new ForbiddenError(
      'Phone rule access denied',
      ErrorCode.PHONE_RULE_ACCESS_DENIED,
    );
  }
}
