import { Injectable } from '@nestjs/common';
import { isMinor, minorBirthDateCutoff } from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { isWithinHiredScope } from '../families/care-scope.util';
import { holdsPermission } from '../families/families.constants';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import type {
  CommandAckDto,
  CommandListQueryDto,
  CreatePhoneCommandDto,
  PhoneCursor,
  PhoneUsageDto,
  UsageListQueryDto,
} from './dto/phone-management.dto';
import {
  LOCATE_MAX_DEVICES,
  PHONE_APP_LIMIT_MAX,
  PHONE_TRANSACTION_RETRY_LIMIT,
} from './phone-management.constants';

const usageSelect = {
  id: true,
  memberId: true,
  deviceId: true,
  appName: true,
  appPackage: true,
  startedAt: true,
  endedAt: true,
  durationSeconds: true,
  createdAt: true,
} as const;

const ruleSelect = {
  id: true,
  familyId: true,
  memberId: true,
  dailyLimitMinutes: true,
  bedtimeStart: true,
  bedtimeEnd: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const commandSelect = {
  id: true,
  creatorUserId: true,
  familyId: true,
  memberId: true,
  targetDeviceId: true,
  commandType: true,
  commandPayload: true,
  status: true,
  resultCode: true,
  resultMessage: true,
  createdAt: true,
  sentAt: true,
  acknowledgedAt: true,
  updatedAt: true,
} as const;

const appLimitSelect = {
  id: true,
  familyId: true,
  memberId: true,
  appPackage: true,
  appName: true,
  dailyLimitMinutes: true,
  lockAfter: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface AppLimitWrite {
  appName?: string | null;
  dailyLimitMinutes: number | null;
  lockAfter: Date | null;
}

interface RuleWrite {
  dailyLimitMinutes?: number | null;
  bedtimeStart?: Date | null;
  bedtimeEnd?: Date | null;
  isActive?: boolean;
}

@Injectable()
export class PhoneManagementRepository {
  constructor(private readonly prisma: PrismaService) {}

  createUsage(
    actorUserId: string,
    familyId: string,
    memberId: string,
    deviceId: string,
    dto: PhoneUsageDto,
    fingerprint: string,
  ) {
    return this.withRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`phone-usage:${deviceId}:${dto.clientRecordId}`}, 0))`,
          );
          const target = await tx.familyMember.findFirst({
            where: {
              id: memberId,
              familyId,
              userId: actorUserId,
              status: 'accepted',
              family: { status: 'active' },
            },
            select: {
              id: true,
              profile: { select: { dateOfBirth: true } },
            },
          });
          const device = await tx.device.findFirst({
            where: { id: deviceId, userId: actorUserId, isActive: true },
            select: { id: true },
          });
          if (!target || !isMinor(target.profile.dateOfBirth) || !device) {
            return { outcome: 'invalid_target' as const };
          }

          const existing = await tx.phoneUsageLog.findUnique({
            where: {
              deviceId_clientRecordId: {
                deviceId,
                clientRecordId: dto.clientRecordId,
              },
            },
            select: { ...usageSelect, requestFingerprint: true },
          });
          if (existing) {
            if (existing.requestFingerprint !== fingerprint) {
              return { outcome: 'conflict' as const };
            }
            return { outcome: 'reused' as const, usage: existing };
          }

          const usage = await tx.phoneUsageLog.create({
            data: {
              memberId,
              deviceId,
              clientRecordId: dto.clientRecordId,
              requestFingerprint: fingerprint,
              appName: dto.appName,
              appPackage: dto.appPackage,
              startedAt: new Date(dto.startedAt),
              endedAt: new Date(dto.endedAt),
              durationSeconds: dto.durationSeconds,
            },
            select: usageSelect,
          });
          return { outcome: 'created' as const, usage };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  async listOwnUsage(
    userId: string,
    query: UsageListQueryDto,
    cursor?: PhoneCursor,
  ) {
    return this.listUsage(
      {
        device: { userId },
        member: {
          userId,
          status: 'accepted',
          family: { status: 'active' },
        },
      },
      query,
      cursor,
    );
  }

  async listManagedUsage(
    actorUserId: string,
    familyId: string,
    memberId: string,
    query: UsageListQueryDto,
    cursor?: PhoneCursor,
  ) {
    const allowed = await this.hasManagerTarget(
      actorUserId,
      familyId,
      memberId,
    );
    if (!allowed) return { outcome: 'forbidden' as const };
    const rows = await this.listUsage({ memberId }, query, cursor);
    return { outcome: 'listed' as const, rows };
  }

  createRule(
    actorUserId: string,
    familyId: string,
    memberId: string,
    data: RuleWrite,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`phone-rule:${familyId}:${memberId}`}, 0))`,
      );
      if (!(await this.hasManagerTarget(actorUserId, familyId, memberId, tx))) {
        return { outcome: 'forbidden' as const };
      }
      const existing = await tx.phoneRule.findUnique({
        where: { familyId_memberId: { familyId, memberId } },
        select: { id: true, isActive: true },
      });
      if (existing?.isActive) return { outcome: 'conflict' as const };
      if (existing) {
        const revived = await tx.phoneRule.update({
          where: { id: existing.id },
          data: {
            creatorUserId: actorUserId,
            dailyLimitMinutes: data.dailyLimitMinutes ?? null,
            bedtimeStart: data.bedtimeStart ?? null,
            bedtimeEnd: data.bedtimeEnd ?? null,
            isActive: true,
          },
          select: ruleSelect,
        });
        return { outcome: 'created' as const, rule: revived };
      }
      const rule = await tx.phoneRule.create({
        data: {
          familyId,
          memberId,
          creatorUserId: actorUserId,
          dailyLimitMinutes: data.dailyLimitMinutes,
          bedtimeStart: data.bedtimeStart,
          bedtimeEnd: data.bedtimeEnd,
          isActive: true,
        },
        select: ruleSelect,
      });
      return { outcome: 'created' as const, rule };
    });
  }

  async listRules(actorUserId: string, familyId: string, memberId: string) {
    if (!(await this.hasManagerTarget(actorUserId, familyId, memberId))) {
      return { outcome: 'forbidden' as const };
    }
    const rules = await this.prisma.phoneRule.findMany({
      where: { familyId, memberId },
      select: ruleSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return { outcome: 'listed' as const, rules };
  }

  /**
   * The child's active Devices a manager may command, with whether the last
   * acknowledged lock/unlock left each one locked.
   */
  async listMemberDevices(
    actorUserId: string,
    familyId: string,
    memberId: string,
  ) {
    const target = await this.getManagerTarget(actorUserId, familyId, memberId);
    if (!target) return { outcome: 'forbidden' as const };
    const devices = await this.prisma.device.findMany({
      where: { userId: target.userId, isActive: true },
      select: {
        id: true,
        deviceName: true,
        platform: true,
        operatingSystem: true,
        batteryLevel: true,
        lastSeenAt: true,
      },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });
    const lastLocks = devices.length
      ? await this.prisma.phoneCommand.findMany({
          where: {
            memberId,
            targetDeviceId: { in: devices.map((d) => d.id) },
            commandType: { in: ['lock', 'unlock'] },
            status: 'completed',
          },
          select: { targetDeviceId: true, commandType: true },
          orderBy: [{ acknowledgedAt: 'desc' }, { id: 'desc' }],
          distinct: ['targetDeviceId'],
        })
      : [];
    const locked = new Set(
      lastLocks
        .filter((c) => c.commandType === 'lock')
        .map((c) => c.targetDeviceId),
    );
    return {
      outcome: 'listed' as const,
      devices: devices.map((d) => ({ ...d, locked: locked.has(d.id) })),
    };
  }

  async confirmedAdult(userId: string) {
    return !!(await this.prisma.profile.findFirst({
      where: { id: userId, dateOfBirth: { lte: minorBirthDateCutoff() } },
      select: { id: true },
    }));
  }

  listOwnRules(userId: string) {
    return this.prisma.phoneRule.findMany({
      where: {
        isActive: true,
        member: {
          userId,
          profile: { dateOfBirth: { gt: minorBirthDateCutoff() } },
          status: 'accepted',
          family: { status: 'active' },
        },
      },
      select: ruleSelect,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  }

  updateRule(
    actorUserId: string,
    familyId: string,
    memberId: string,
    ruleId: string,
    data: RuleWrite,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`phone-rule:${ruleId}`}, 0))`,
      );
      if (!(await this.hasManagerTarget(actorUserId, familyId, memberId, tx))) {
        return { outcome: 'forbidden' as const };
      }
      const existing = await tx.phoneRule.findFirst({
        where: { id: ruleId, familyId, memberId },
        select: ruleSelect,
      });
      if (!existing) return { outcome: 'not_found' as const };
      const dailyLimitMinutes =
        data.dailyLimitMinutes === undefined
          ? existing.dailyLimitMinutes
          : data.dailyLimitMinutes;
      const bedtimeStart =
        data.bedtimeStart === undefined
          ? existing.bedtimeStart
          : data.bedtimeStart;
      const bedtimeEnd =
        data.bedtimeEnd === undefined ? existing.bedtimeEnd : data.bedtimeEnd;
      if (
        dailyLimitMinutes === null &&
        (bedtimeStart === null || bedtimeEnd === null)
      ) {
        return { outcome: 'invalid_configuration' as const };
      }
      const rule = await tx.phoneRule.update({
        where: { id: ruleId },
        data: {
          ...data,
          updatedAt: new Date(),
        },
        select: ruleSelect,
      });
      return { outcome: 'updated' as const, rule };
    });
  }

  deactivateRule(
    actorUserId: string,
    familyId: string,
    memberId: string,
    ruleId: string,
  ) {
    return this.updateRule(actorUserId, familyId, memberId, ruleId, {
      isActive: false,
    });
  }

  async listAppLimits(actorUserId: string, familyId: string, memberId: string) {
    if (!(await this.hasManagerTarget(actorUserId, familyId, memberId))) {
      return { outcome: 'forbidden' as const };
    }
    const limits = await this.prisma.phoneAppLimit.findMany({
      where: { familyId, memberId, isActive: true },
      select: appLimitSelect,
      orderBy: [{ appPackage: 'asc' }],
      take: PHONE_APP_LIMIT_MAX,
    });
    return { outcome: 'listed' as const, limits };
  }

  /** Creates, replaces or revives the one limit for [appPackage]. */
  upsertAppLimit(
    actorUserId: string,
    familyId: string,
    memberId: string,
    appPackage: string,
    data: AppLimitWrite,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`phone-app-limit:${familyId}:${memberId}`}, 0))`,
      );
      if (!(await this.hasManagerTarget(actorUserId, familyId, memberId, tx))) {
        return { outcome: 'forbidden' as const };
      }
      const existing = await tx.phoneAppLimit.findUnique({
        where: {
          familyId_memberId_appPackage: { familyId, memberId, appPackage },
        },
        select: { id: true, isActive: true },
      });
      if (!existing?.isActive) {
        const active = await tx.phoneAppLimit.count({
          where: { familyId, memberId, isActive: true },
        });
        if (active >= PHONE_APP_LIMIT_MAX) {
          return { outcome: 'too_many' as const };
        }
      }
      const fields = {
        dailyLimitMinutes: data.dailyLimitMinutes,
        lockAfter: data.lockAfter,
        isActive: true,
        ...(data.appName === undefined ? {} : { appName: data.appName }),
      };
      const limit = existing
        ? await tx.phoneAppLimit.update({
            where: { id: existing.id },
            data: { ...fields, updatedAt: new Date() },
            select: appLimitSelect,
          })
        : await tx.phoneAppLimit.create({
            data: {
              familyId,
              memberId,
              appPackage,
              creatorUserId: actorUserId,
              ...fields,
            },
            select: appLimitSelect,
          });
      return { outcome: 'saved' as const, limit };
    });
  }

  async deactivateAppLimit(
    actorUserId: string,
    familyId: string,
    memberId: string,
    appPackage: string,
  ) {
    if (!(await this.hasManagerTarget(actorUserId, familyId, memberId))) {
      return { outcome: 'forbidden' as const };
    }
    const result = await this.prisma.phoneAppLimit.updateMany({
      where: { familyId, memberId, appPackage, isActive: true },
      data: { isActive: false, updatedAt: new Date() },
    });
    return result.count
      ? { outcome: 'deactivated' as const }
      : { outcome: 'not_found' as const };
  }

  /** Active per-app limits for every family where [userId] is the child. */
  listOwnAppLimits(userId: string) {
    return this.prisma.phoneAppLimit.findMany({
      where: {
        isActive: true,
        member: {
          userId,
          profile: { dateOfBirth: { gt: minorBirthDateCutoff() } },
          status: 'accepted',
          family: { status: 'active' },
        },
      },
      select: appLimitSelect,
      orderBy: [{ appPackage: 'asc' }, { id: 'asc' }],
      take: PHONE_APP_LIMIT_MAX * 4,
    });
  }

  createCommand(
    actorUserId: string,
    familyId: string,
    memberId: string,
    deviceId: string,
    dto: CreatePhoneCommandDto,
    fingerprint: string,
  ) {
    return this.withRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`phone-command:${actorUserId}:${dto.clientRequestId}`}, 0))`,
          );
          const target = await this.getManagerTarget(
            actorUserId,
            familyId,
            memberId,
            tx,
          );
          if (!target) return { outcome: 'forbidden' as const };
          const device = await tx.device.findFirst({
            where: { id: deviceId, userId: target.userId, isActive: true },
            select: { id: true, fcmToken: true },
          });
          if (!device) return { outcome: 'invalid_target' as const };

          const existing = await tx.phoneCommand.findUnique({
            where: {
              creatorUserId_clientRequestId: {
                creatorUserId: actorUserId,
                clientRequestId: dto.clientRequestId,
              },
            },
            select: { ...commandSelect, requestFingerprint: true },
          });
          if (existing) {
            if (existing.requestFingerprint !== fingerprint) {
              return { outcome: 'conflict' as const };
            }
            return {
              outcome: 'reused' as const,
              command: existing,
              targetUserId: target.userId,
              fcmToken: device.fcmToken,
            };
          }

          const command = await tx.phoneCommand.create({
            data: {
              familyId,
              memberId,
              targetDeviceId: deviceId,
              creatorUserId: actorUserId,
              clientRequestId: dto.clientRequestId,
              requestFingerprint: fingerprint,
              commandType: dto.commandType,
              commandPayload:
                dto.commandType === 'warning'
                  ? { message: dto.message }
                  : Prisma.JsonNull,
            },
            select: commandSelect,
          });
          return {
            outcome: 'created' as const,
            command,
            targetUserId: target.userId,
            fcmToken: device.fcmToken,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  markCommandSent(commandId: string) {
    return this.prisma.phoneCommand.updateMany({
      where: { id: commandId, status: 'pending' },
      data: { status: 'sent', sentAt: new Date(), updatedAt: new Date() },
    });
  }

  clearInvalidToken(deviceId: string, token: string) {
    return this.prisma.device.updateMany({
      where: { id: deviceId, fcmToken: token },
      data: { fcmToken: null, updatedAt: new Date() },
    });
  }

  // Expire outstanding commands in one query. A later grant must not revive them.
  private cancelRevokedCommands(
    db: Prisma.TransactionClient,
    deviceId: string,
  ) {
    return db.$executeRaw(Prisma.sql`
      UPDATE public.phone_commands c SET status='failed', result_code='ACCESS_REVOKED',
        executed_at=now(), updated_at=now()
      WHERE c.target_device_id=${deviceId}::uuid AND c.status IN ('pending','sent')
      AND NOT EXISTS (
        SELECT 1 FROM public.family_members target
        JOIN public.profiles p ON p.id=target.user_id
        JOIN public.families f ON f.id=target.family_id AND f.status='active'
        JOIN public.family_members actor ON actor.family_id=f.id AND actor.user_id=c.created_by
        WHERE target.id=c.member_id AND target.status='accepted' AND f.id=c.family_id
          AND actor.status='accepted' AND actor.can_manage_care AND actor.user_id<>target.user_id
          AND (NOT actor.is_hired OR EXISTS (
            SELECT 1 FROM public.family_member_care_scopes scope
            WHERE scope.member_id=actor.id AND scope.target_member_id=target.id))
          AND CASE WHEN c.command_type='locate'
            THEN actor.can_view_location IS NOT FALSE OR f.owner_user_id=actor.user_id
            ELSE p.date_of_birth > ${minorBirthDateCutoff()}::date END
      )`);
  }

  async listDeviceCommands(
    userId: string,
    deviceId: string,
    query: CommandListQueryDto,
    cursor?: PhoneCursor,
  ) {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, userId, isActive: true },
      select: { id: true },
    });
    if (!device) return { outcome: 'forbidden' as const };
    await this.cancelRevokedCommands(this.prisma, deviceId);
    const commands = await this.listCommands(
      {
        targetDeviceId: deviceId,
        member: {
          userId,
          status: 'accepted',
          family: { status: 'active' },
        },
      },
      query,
      cursor,
    );
    return { outcome: 'listed' as const, commands };
  }

  async listManagedCommands(
    actorUserId: string,
    familyId: string,
    memberId: string,
    query: CommandListQueryDto,
    cursor?: PhoneCursor,
  ) {
    if (!(await this.hasManagerTarget(actorUserId, familyId, memberId))) {
      return { outcome: 'forbidden' as const };
    }
    const commands = await this.listCommands(
      { familyId, memberId },
      query,
      cursor,
    );
    return { outcome: 'listed' as const, commands };
  }

  acknowledgeCommand(
    userId: string,
    deviceId: string,
    commandId: string,
    dto: CommandAckDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`phone-command:${commandId}`}, 0))`,
      );
      const device = await tx.device.findFirst({
        where: { id: deviceId, userId, isActive: true },
        select: { id: true },
      });
      if (!device) return { outcome: 'forbidden' as const };
      await this.cancelRevokedCommands(tx, deviceId);
      const command = await tx.phoneCommand.findFirst({
        where: {
          id: commandId,
          targetDeviceId: deviceId,
          member: {
            userId,
            status: 'accepted',
            family: { status: 'active' },
          },
        },
        select: commandSelect,
      });
      if (!command) return { outcome: 'not_found' as const };
      if (command.status === 'completed' || command.status === 'failed') {
        const same =
          command.status === dto.status &&
          command.resultCode === (dto.resultCode ?? null) &&
          command.resultMessage === (dto.message ?? null);
        return same
          ? { outcome: 'unchanged' as const, command }
          : { outcome: 'invalid_state' as const };
      }
      const updated = await tx.phoneCommand.update({
        where: { id: commandId },
        data: {
          status: dto.status,
          resultCode: dto.resultCode,
          resultMessage: dto.message,
          acknowledgedAt: new Date(),
          updatedAt: new Date(),
        },
        select: commandSelect,
      });
      return { outcome: 'updated' as const, command: updated };
    });
  }

  /**
   * "Làm mới vị trí ngay" (02.8b): a `locate` command for each recently
   * seen phone of [memberId]. Any member a care manager may manage, of any
   * age, as long as the manager may see positions. The phone only sends a
   * fix; who sees it still follows that member's sharing.
   */
  createLocateCommands(
    actorUserId: string,
    familyId: string,
    memberId: string,
    newRequestId: () => string,
    fingerprint: (deviceId: string) => string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const [manager, target] = await Promise.all([
        tx.familyMember.findFirst({
          where: {
            familyId,
            userId: actorUserId,
            canManageCare: true,
            status: 'accepted',
            family: { status: 'active' },
          },
          select: {
            id: true,
            userId: true,
            canManageCare: true,
            canViewLocation: true,
            isHired: true,
            careScopes: { select: { targetMemberId: true } },
            family: { select: { ownerUserId: true } },
          },
        }),
        tx.familyMember.findFirst({
          where: {
            id: memberId,
            familyId,
            status: 'accepted',
            family: { status: 'active' },
          },
          select: { id: true, userId: true },
        }),
      ]);
      if (
        !manager ||
        !target ||
        target.userId === actorUserId ||
        !isWithinHiredScope(manager, target.id) ||
        !holdsPermission(manager, 'canViewLocation')
      ) {
        return { outcome: 'forbidden' as const };
      }
      const devices = await tx.device.findMany({
        where: { userId: target.userId, isActive: true },
        select: { id: true, fcmToken: true },
        orderBy: { lastSeenAt: 'desc' },
        take: LOCATE_MAX_DEVICES,
      });
      const commands = [];
      for (const device of devices) {
        const command = await tx.phoneCommand.create({
          data: {
            familyId,
            memberId,
            targetDeviceId: device.id,
            creatorUserId: actorUserId,
            clientRequestId: newRequestId(),
            requestFingerprint: fingerprint(device.id),
            commandType: 'locate',
            commandPayload: Prisma.JsonNull,
          },
          select: commandSelect,
        });
        commands.push({ command, fcmToken: device.fcmToken });
      }
      return {
        outcome: 'created' as const,
        targetUserId: target.userId,
        commands,
      };
    });
  }

  async hasManagerTarget(
    actorUserId: string,
    familyId: string,
    memberId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    return Boolean(
      await this.getManagerTarget(actorUserId, familyId, memberId, tx),
    );
  }

  private async getManagerTarget(
    actorUserId: string,
    familyId: string,
    memberId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const [manager, target] = await Promise.all([
      tx.familyMember.findFirst({
        where: {
          familyId,
          userId: actorUserId,
          canManageCare: true,
          status: 'accepted',
          family: { status: 'active' },
        },
        select: {
          id: true,
          userId: true,
          canManageCare: true,
          isHired: true,
          careScopes: { select: { targetMemberId: true } },
          family: { select: { ownerUserId: true } },
        },
      }),
      tx.familyMember.findFirst({
        where: {
          id: memberId,
          familyId,
          status: 'accepted',
          family: { status: 'active' },
        },
        select: {
          id: true,
          userId: true,
          profile: { select: { dateOfBirth: true } },
        },
      }),
    ]);
    if (!manager || !target) return null;
    if (target.userId === actorUserId) return null;
    if (!isMinor(target.profile.dateOfBirth)) return null;
    if (!isWithinHiredScope(manager, target.id)) return null;
    return target;
  }

  private listUsage(
    where: Prisma.PhoneUsageLogWhereInput,
    query: UsageListQueryDto,
    cursor?: PhoneCursor,
  ) {
    return this.prisma.phoneUsageLog.findMany({
      where: {
        ...where,
        startedAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {}),
        },
        ...(cursor
          ? {
              OR: [
                { startedAt: { lt: cursor.createdAt } },
                { startedAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: usageSelect,
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  private listCommands(
    where: Prisma.PhoneCommandWhereInput,
    query: CommandListQueryDto,
    cursor?: PhoneCursor,
  ) {
    return this.prisma.phoneCommand.findMany({
      where: {
        ...where,
        ...(query.status === 'all' ? {} : { status: query.status }),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: commandSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  private async withRetry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= PHONE_TRANSACTION_RETRY_LIMIT; attempt++) {
      try {
        return await work();
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2002' || error.code === 'P2034');
        if (!retryable || attempt === PHONE_TRANSACTION_RETRY_LIMIT)
          throw error;
      }
    }
    throw new Error('Unreachable phone management transaction retry state');
  }
}
