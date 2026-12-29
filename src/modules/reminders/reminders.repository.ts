import {
  requestFingerprint,
  verifyFingerprint,
} from '../../common/utils/request-fingerprint';
import { serializableWrite } from '../../infrastructure/database/serializable-write';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import {
  HiredScopeActor,
  isWithinHiredScope,
} from '../families/care-scope.util';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { holdsPermission } from '../families/families.constants';
import type { KinshipCode } from '../families/kinship/kinship.codes';
import { kinshipWordsFor } from '../families/kinship/kinship-words';
import {
  CreateReminderDto,
  ReminderCursor,
  ReminderListQueryDto,
  ReminderLogCursor,
  ReminderLogQueryDto,
  UpdateReminderDto,
} from './dto/reminder.dto';
import {
  nextOccurrenceForSchedule,
  StoredReminderSchedule,
  storedScheduleToDto,
} from './reminder-schedule';
import {
  REMINDER_AGENDA_MAX_REMINDERS,
  REMINDER_CATCH_UP_WINDOW_MS,
  REMINDER_CONFIRM_WINDOW_MS,
  REMINDER_LOG_COMPLETED,
  REMINDER_LOG_DUE,
  REMINDER_LOG_MISSED,
  REMINDER_TRANSACTION_RETRIES,
} from './reminders.constants';

export const safeReminderSelect = {
  id: true,
  familyId: true,
  creatorUserId: true,
  title: true,
  description: true,
  reminderType: true,
  priority: true,
  startAt: true,
  scheduleType: true,
  scheduleRule: true,
  timezone: true,
  endAt: true,
  nextOccurrenceAt: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  creator: { select: { id: true, fullName: true, avatarUrl: true } },
  targets: {
    select: {
      member: {
        select: {
          id: true,
          userId: true,
          displayName: true,
          status: true,
          profile: { select: { fullName: true, avatarUrl: true } },
        },
      },
    },
    orderBy: { memberId: 'asc' as const },
  },
} as const;

// Typed so a wrong relation or field name fails the typecheck: the unit
// tests mock Prisma and cannot catch it.
const visibleReminderWhere = (userId: string): Prisma.ReminderWhereInput => ({
  OR: [
    {
      creatorUserId: userId,
      family: {
        status: 'active',
        members: { some: { userId, status: 'accepted' } },
      },
    },
    {
      family: {
        status: 'active',
        members: {
          some: {
            userId,
            status: 'accepted',
            canManageCare: true,
            isHired: false,
          },
        },
      },
    },
    {
      family: {
        status: 'active',
        ownerUserId: userId,
        members: {
          some: { userId, status: 'accepted', canManageCare: true },
        },
      },
    },
    {
      family: { status: 'active' },
      targets: {
        some: {
          member: {
            status: 'accepted',
            targetedByCareScopes: {
              some: {
                member: {
                  userId,
                  status: 'accepted',
                  canManageCare: true,
                  isHired: true,
                },
              },
            },
          },
        },
      },
    },
    {
      family: { status: 'active' },
      targets: {
        some: { member: { userId, status: 'accepted' } },
      },
    },
  ],
});

export const safeReminderLogSelect = {
  id: true,
  reminderId: true,
  memberId: true,
  scheduledAt: true,
  status: true,
  processedAt: true,
  completedAt: true,
  completedByUserId: true,
  completedByName: true,
  member: {
    select: {
      userId: true,
      displayName: true,
      profile: { select: { fullName: true, avatarUrl: true } },
    },
  },
} as const;

const toScheduleData = (schedule: StoredReminderSchedule) => ({
  ...schedule,
  scheduleRule:
    // SQL NULL, not JSON `null`: reminders_schedule_rule_check only allows
    // NULL or a JSON object.
    schedule.scheduleRule === null
      ? Prisma.DbNull
      : (schedule.scheduleRule as Prisma.InputJsonValue),
});

@Injectable()
export class RemindersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    actorUserId: string,
    dto: CreateReminderDto,
    schedule: StoredReminderSchedule | (() => StoredReminderSchedule),
  ) {
    const requestId = dto.clientRequestId;
    const fingerprint = requestFingerprint({
      ...dto,
      targetMemberIds: [...dto.targetMemberIds].sort(),
    });
    return serializableWrite(
      this.prisma,
      async (tx) => {
        // Any member may remind themself; only managers remind others.
        const manager = await tx.familyMember.findFirst({
          where: {
            familyId: dto.familyId,
            userId: actorUserId,
            status: 'accepted',
            family: { status: 'active' },
          },
          select: {
            id: true,
            userId: true,
            canManageCare: true,
            canManageZones: true,
            isHired: true,
            careScopes: { select: { targetMemberId: true } },
            family: { select: { ownerUserId: true } },
          },
        });
        if (!manager) return { outcome: 'forbidden' as const };
        const targets = await tx.familyMember.findMany({
          where: {
            id: { in: dto.targetMemberIds },
            familyId: dto.familyId,
            status: 'accepted',
            family: { status: 'active' },
          },
          select: {
            id: true,
            userId: true,
            isCareRecipient: true,
            profile: { select: { dateOfBirth: true } },
          },
        });
        if (
          targets.length !== dto.targetMemberIds.length ||
          targets.some(
            (target) => !this.canTarget(actorUserId, manager, target),
          )
        ) {
          return { outcome: 'invalid_target' as const };
        }
        if (requestId) {
          const existing = await tx.reminder.findUnique({
            where: {
              creatorUserId_clientRequestId: {
                creatorUserId: actorUserId,
                clientRequestId: requestId,
              },
            },
            select: { ...safeReminderSelect, requestFingerprint: true },
          });
          if (existing) {
            verifyFingerprint(existing.requestFingerprint, fingerprint);
            return { outcome: 'reused' as const, reminder: existing };
          }
        }
        const reminder = await tx.reminder.create({
          data: {
            ...(requestId
              ? { clientRequestId: requestId, requestFingerprint: fingerprint }
              : {}),
            familyId: dto.familyId,
            creatorUserId: actorUserId,
            title: dto.title,
            description: dto.description,
            reminderType: dto.reminderType,
            priority: dto.priority,
            ...toScheduleData(
              typeof schedule === 'function' ? schedule() : schedule,
            ),
            targets: {
              create: targets.map(({ id }) => ({ memberId: id })),
            },
          },
          select: safeReminderSelect,
        });
        return { outcome: 'created' as const, reminder };
      },
      !!requestId,
    );
  }

  listVisible(
    userId: string,
    query: ReminderListQueryDto,
    cursor?: ReminderCursor,
  ) {
    return this.prisma.reminder.findMany({
      where: {
        AND: [
          visibleReminderWhere(userId),
          ...(cursor
            ? [
                {
                  OR: [
                    { createdAt: { lt: cursor.createdAt } },
                    { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                  ],
                },
              ]
            : []),
        ],
        ...(query.active ? { isActive: query.active === 'true' } : {}),
      },
      select: safeReminderSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  listUpcoming(userId: string, now: Date, until: Date, limit: number) {
    return this.prisma.reminder.findMany({
      where: {
        ...visibleReminderWhere(userId),
        isActive: true,
        nextOccurrenceAt: { not: null, gte: now, lte: until },
      },
      select: safeReminderSelect,
      orderBy: [{ nextOccurrenceAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  findVisible(userId: string, reminderId: string) {
    return this.prisma.reminder.findFirst({
      where: { id: reminderId, ...visibleReminderWhere(userId) },
      select: { ...safeReminderSelect, cancelledThrough: true },
    });
  }

  async update(
    actorUserId: string,
    reminderId: string,
    dto: UpdateReminderDto,
    schedule: StoredReminderSchedule | undefined,
    reactivatedNextOccurrenceAt: Date | null | undefined,
  ) {
    return serializableWrite(this.prisma, async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`reminder:${reminderId}`}, 0))`,
      );
      const existing = await tx.reminder.findUnique({
        where: { id: reminderId },
        select: {
          id: true,
          familyId: true,
          isActive: true,
          creatorUserId: true,
        },
      });
      if (!existing) return { outcome: 'not_found' as const };
      const manager = await tx.familyMember.findFirst({
        where: {
          familyId: existing.familyId,
          userId: actorUserId,
          status: 'accepted',
          family: { status: 'active' },
        },
        select: {
          id: true,
          userId: true,
          canManageCare: true,
          canManageZones: true,
          isHired: true,
          careScopes: { select: { targetMemberId: true } },
          family: { select: { ownerUserId: true } },
        },
      });
      if (!manager) return { outcome: 'not_found' as const };
      const current = await tx.reminderTarget.findMany({
        where: { reminderId },
        select: { memberId: true },
      });
      // A member who is not a manager only changes their own reminder: one
      // they created whose every recipient is themself.
      const ownOnly =
        existing.creatorUserId === actorUserId &&
        current.length > 0 &&
        current.every(({ memberId }) => memberId === manager.id);
      if (!manager.canManageCare && !ownOnly) {
        return { outcome: 'not_found' as const };
      }
      // A manager whose "zones & reminders" right is off still sees the
      // reminder but no longer changes one that reaches anyone else.
      if (!ownOnly && !holdsPermission(manager, 'canManageZones')) {
        return { outcome: 'forbidden' as const };
      }
      // A hired caregiver changes a reminder only when every current
      // recipient is in their care scope (or is themself).
      if (
        current.some(
          ({ memberId }) =>
            memberId !== manager.id && !isWithinHiredScope(manager, memberId),
        )
      ) {
        return { outcome: 'forbidden' as const };
      }
      if (dto.targetMemberIds) {
        const targets = await tx.familyMember.findMany({
          where: {
            id: { in: dto.targetMemberIds },
            familyId: existing.familyId,
            status: 'accepted',
            family: { status: 'active' },
          },
          select: {
            id: true,
            userId: true,
            isCareRecipient: true,
            profile: { select: { dateOfBirth: true } },
          },
        });
        if (
          targets.length !== dto.targetMemberIds.length ||
          targets.some(
            (target) => !this.canTarget(actorUserId, manager, target),
          )
        ) {
          return { outcome: 'invalid_target' as const };
        }
        await tx.reminderTarget.deleteMany({ where: { reminderId } });
        await tx.reminderTarget.createMany({
          data: dto.targetMemberIds.map((memberId) => ({
            reminderId,
            memberId,
          })),
        });
      }
      const reminder = await tx.reminder.update({
        where: { id: reminderId },
        data: {
          title: dto.title,
          description: dto.description,
          reminderType: dto.reminderType,
          priority: dto.priority,
          ...(schedule ? toScheduleData(schedule) : {}),
          ...(schedule && !existing.isActive && dto.isActive !== true
            ? { nextOccurrenceAt: null }
            : {}),
          ...(dto.isActive === false
            ? {
                isActive: false,
                nextOccurrenceAt: null,
                cancelledThrough: new Date(),
              }
            : dto.isActive === true
              ? {
                  isActive: true,
                  nextOccurrenceAt:
                    schedule?.nextOccurrenceAt ?? reactivatedNextOccurrenceAt,
                }
              : {}),
          updatedAt: new Date(),
        },
        select: safeReminderSelect,
      });
      return { outcome: 'updated' as const, reminder };
    });
  }

  deactivate(actorUserId: string, reminderId: string) {
    return this.update(
      actorUserId,
      reminderId,
      { isActive: false },
      undefined,
      undefined,
    );
  }

  /**
   * [memberIds] limits the history to those recipients; null shows all.
   */
  listLogs(
    userId: string,
    reminderId: string,
    query: ReminderLogQueryDto,
    cursor?: ReminderLogCursor,
    memberIds: string[] | null = null,
    active?: { targets: string[]; cancelledThrough: Date | null },
  ) {
    return this.prisma.reminderLog.findMany({
      where: {
        reminderId,
        reminder: visibleReminderWhere(userId),
        ...(active
          ? {
              AND: [
                {
                  OR: [
                    { status: { not: REMINDER_LOG_DUE } },
                    {
                      memberId: { in: active.targets },
                      ...(active.cancelledThrough
                        ? { scheduledAt: { gt: active.cancelledThrough } }
                        : {}),
                    },
                  ],
                },
              ],
            }
          : {}),
        ...(memberIds ? { memberId: { in: memberIds } } : {}),
        ...(cursor
          ? {
              OR: [
                { scheduledAt: { lt: cursor.scheduledAt } },
                { scheduledAt: cursor.scheduledAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: safeReminderLogSelect,
      orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  async canView(userId: string, reminderId: string) {
    return Boolean(
      await this.prisma.reminder.findFirst({
        where: { id: reminderId, ...visibleReminderWhere(userId) },
        select: { id: true },
      }),
    );
  }

  listDue(now: Date, limit: number) {
    return this.prisma.reminder.findMany({
      where: {
        isActive: true,
        family: { status: 'active' },
        nextOccurrenceAt: { not: null, lte: now },
      },
      select: { id: true, nextOccurrenceAt: true },
      orderBy: [{ nextOccurrenceAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  async claimOccurrence(
    reminderId: string,
    occurrenceAt: Date,
    now: Date,
    catchUpCutoff: Date,
  ) {
    return this.withSerializableRetry(async () =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`reminder:${reminderId}`}, 0))`,
          );
          const reminder = await tx.reminder.findFirst({
            where: {
              id: reminderId,
              isActive: true,
              nextOccurrenceAt: occurrenceAt,
              family: { status: 'active' },
            },
            select: {
              id: true,
              familyId: true,
              scheduleType: true,
              timezone: true,
              startAt: true,
              endAt: true,
              scheduleRule: true,
              targets: {
                where: { member: { status: 'accepted' } },
                select: {
                  memberId: true,
                  member: { select: { familyId: true } },
                },
              },
            },
          });
          if (!reminder) return { outcome: 'skipped' as const, dueLogIds: [] };
          const isMissed = occurrenceAt < catchUpCutoff;
          const status = isMissed ? REMINDER_LOG_MISSED : REMINDER_LOG_DUE;
          const authorizedTargets = reminder.targets.filter(
            (target) => target.member.familyId === reminder.familyId,
          );
          await tx.reminderLog.createMany({
            data: authorizedTargets.map(({ memberId }) => ({
              reminderId,
              memberId,
              scheduledAt: occurrenceAt,
              status,
              processedAt: now,
            })),
            skipDuplicates: true,
          });
          const schedule = storedScheduleToDto(reminder);
          const nextOccurrenceAt = nextOccurrenceForSchedule(
            schedule,
            isMissed ? now : occurrenceAt,
          );
          await tx.reminder.update({
            where: { id: reminderId },
            data: {
              nextOccurrenceAt,
              isActive: nextOccurrenceAt !== null,
              updatedAt: now,
            },
          });
          const dueLogs = isMissed
            ? []
            : await tx.reminderLog.findMany({
                where: {
                  reminderId,
                  scheduledAt: occurrenceAt,
                  status: REMINDER_LOG_DUE,
                  notificationProcessedAt: null,
                },
                select: { id: true },
              });
          return {
            outcome: isMissed ? ('missed' as const) : ('due' as const),
            dueLogIds: dueLogs.map(({ id }) => id),
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  listPendingNotificationLogs(limit: number) {
    return this.prisma.reminderLog.findMany({
      where: {
        status: REMINDER_LOG_DUE,
        reminder: { family: { status: 'active' } },
        notificationProcessedAt: null,
      },
      select: { id: true },
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  markNotificationProcessed(logId: string) {
    return this.prisma.reminderLog.updateMany({
      where: { id: logId, notificationProcessedAt: null },
      data: { notificationProcessedAt: new Date() },
    });
  }

  /**
   * Recipient confirms a due occurrence. Only the recipient may, and only
   * while the occurrence is still due; repeating it is a no-op.
   */
  async completeLog(
    userId: string,
    logId: string,
    note: string | null | undefined,
    now: Date,
  ) {
    return serializableWrite(this.prisma, async (tx) => {
      const log = await tx.reminderLog.findFirst({
        where: {
          id: logId,
          member: { userId, status: 'accepted' },
          reminder: { family: { status: 'active' } },
        },
        select: {
          id: true,
          status: true,
          scheduledAt: true,
          memberId: true,
          reminder: {
            select: {
              cancelledThrough: true,
              targets: { select: { memberId: true } },
            },
          },
        },
      });
      if (!log) return { outcome: 'not_found' as const };
      if (log.status === REMINDER_LOG_MISSED) {
        return { outcome: 'missed' as const };
      }
      if (log.status === REMINDER_LOG_DUE) {
        if (
          log.scheduledAt.getTime() + REMINDER_CONFIRM_WINDOW_MS <=
            now.getTime() ||
          (log.reminder.cancelledThrough &&
            log.scheduledAt <= log.reminder.cancelledThrough) ||
          !log.reminder.targets.some((t) => t.memberId === log.memberId)
        )
          return { outcome: 'missed' as const };
        await tx.reminderLog.updateMany({
          where: { id: logId, status: REMINDER_LOG_DUE },
          data: {
            status: REMINDER_LOG_COMPLETED,
            completedAt: now,
            ...(note !== undefined ? { note } : {}),
          },
        });
      }
      const updated = await tx.reminderLog.findUniqueOrThrow({
        where: { id: logId },
        select: safeReminderLogSelect,
      });
      if (updated.status === REMINDER_LOG_MISSED) {
        return { outcome: 'missed' as const };
      }
      return {
        outcome: 'completed' as const,
        changed: log.status === REMINDER_LOG_DUE,
        log: updated,
      };
    });
  }

  /** Current membership and hired scope are checked inside the transaction. */
  async careAction(
    userId: string,
    logId: string,
    action: 'resend' | 'complete',
    now: Date,
  ) {
    return this.withSerializableRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'reminder-care:' + logId}, 0))`,
          );
          const log = await tx.reminderLog.findFirst({
            where: {
              id: logId,
              member: { status: 'accepted' },
              reminder: { family: { status: 'active' } },
            },
            select: {
              ...safeReminderLogSelect,
              reminder: {
                select: {
                  familyId: true,
                  cancelledThrough: true,
                  targets: { select: { memberId: true } },
                },
              },
            },
          });
          if (!log) return { outcome: 'not_found' as const };
          const actor = await tx.familyMember.findFirst({
            where: {
              familyId: log.reminder.familyId,
              userId,
              status: 'accepted',
              canManageCare: true,
              family: { status: 'active' },
            },
            select: {
              id: true,
              userId: true,
              isHired: true,
              careScopes: { select: { targetMemberId: true } },
              displayName: true,
              profile: { select: { fullName: true } },
              family: { select: { ownerUserId: true } },
            },
          });
          if (!actor || !isWithinHiredScope(actor, log.memberId))
            return { outcome: 'forbidden' as const };
          if (action === 'complete' && log.status === REMINDER_LOG_COMPLETED)
            return { outcome: 'completed' as const, changed: false, log };
          if (
            log.status !== REMINDER_LOG_DUE ||
            log.scheduledAt.getTime() + REMINDER_CONFIRM_WINDOW_MS <=
              now.getTime()
          )
            return { outcome: 'missed' as const };
          if (
            (log.reminder.cancelledThrough &&
              log.scheduledAt <= log.reminder.cancelledThrough) ||
            !log.reminder.targets.some((t) => t.memberId === log.memberId)
          )
            return { outcome: 'missed' as const };
          if (action === 'resend') {
            const recent = await tx.reminderResend.findFirst({
              where: {
                logId,
                createdAt: { gt: new Date(now.getTime() - 60_000) },
              },
              select: { id: true },
            });
            if (recent) return { outcome: 'cooldown' as const };
            const request = await tx.reminderResend.create({
              data: { logId, requestedByUserId: userId, createdAt: now },
            });
            return { outcome: 'resent' as const, request };
          }
          const changed = await tx.reminderLog.updateMany({
            where: { id: logId, status: REMINDER_LOG_DUE },
            data: {
              status: REMINDER_LOG_COMPLETED,
              completedAt: now,
              completedByUserId: userId,
              completedByName:
                actor.displayName?.trim() ||
                actor.profile.fullName?.trim() ||
                'Thành viên',
            },
          });
          const updated = await tx.reminderLog.findUniqueOrThrow({
            where: { id: logId },
            select: safeReminderLogSelect,
          });
          if (updated.status !== REMINDER_LOG_COMPLETED)
            return { outcome: 'missed' as const };
          return {
            outcome: 'completed' as const,
            changed: changed.count > 0,
            log: updated,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }
  /**
   * The recipient asks to be reminded again at [sendAt] ("Nhắc 10p"). One
   * snooze per occurrence is pending at a time: a new one moves it.
   */
  async snoozeLog(userId: string, logId: string, sendAt: Date, now: Date) {
    return this.withSerializableRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'reminder-care:' + logId}, 0))`,
          );
          const log = await tx.reminderLog.findFirst({
            where: {
              id: logId,
              member: { userId, status: 'accepted' },
              reminder: { family: { status: 'active' } },
            },
            select: {
              id: true,
              status: true,
              scheduledAt: true,
              memberId: true,
              reminder: {
                select: {
                  cancelledThrough: true,
                  targets: { select: { memberId: true } },
                },
              },
            },
          });
          if (!log) return { outcome: 'not_found' as const };
          if (
            (log.reminder.cancelledThrough &&
              log.scheduledAt <= log.reminder.cancelledThrough) ||
            !log.reminder.targets.some((t) => t.memberId === log.memberId)
          )
            return { outcome: 'missed' as const };
          const deadline =
            log.scheduledAt.getTime() + REMINDER_CONFIRM_WINDOW_MS;
          if (
            log.status !== REMINDER_LOG_DUE ||
            deadline <= now.getTime() ||
            deadline <= sendAt.getTime()
          )
            return { outcome: 'missed' as const };
          const pending = await tx.reminderResend.findFirst({
            where: {
              logId,
              requestedByUserId: userId,
              notificationProcessedAt: null,
              sendAt: { gt: now },
            },
            select: { id: true },
          });
          const request = pending
            ? await tx.reminderResend.update({
                where: { id: pending.id },
                data: { sendAt },
              })
            : await tx.reminderResend.create({
                data: {
                  logId,
                  requestedByUserId: userId,
                  createdAt: now,
                  sendAt,
                },
              });
          return { outcome: 'snoozed' as const, request };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }
  /** Resends due now; a snooze waits until its send_at. */
  pendingResends(limit: number, now: Date = new Date()) {
    return this.prisma.reminderResend.findMany({
      where: {
        notificationProcessedAt: null,
        sendAt: { lte: now },
        log: { reminder: { family: { status: 'active' } } },
      },
      select: { id: true },
      take: limit,
      orderBy: { sendAt: 'asc' },
    });
  }
  markResendProcessed(id: string) {
    return this.prisma.reminderResend.updateMany({
      where: { id, notificationProcessedAt: null },
      data: { notificationProcessedAt: new Date() },
    });
  }
  /**
   * Due occurrences nobody confirmed before [cutoff] become missed. The same
   * write clears `notification_processed_at`: the managers' notice is now
   * owed, until [markNotificationProcessed].
   */
  async markUnconfirmedMissed(cutoff: Date, limit: number) {
    // Filter before LIMIT so cancelled rows cannot starve valid occurrences.
    // A naturally exhausted one-off reminder still has an actionable last log.
    const missed = await this.prisma.$queryRaw<
      Array<{ id: string }>
    >(Prisma.sql`
      WITH eligible AS (
        SELECT l.id
        FROM public.reminder_logs l
        JOIN public.reminders r ON r.id = l.reminder_id
        JOIN public.families f ON f.id = r.family_id AND f.status = 'active'
        JOIN public.family_members m ON m.id = l.member_id AND m.family_id = f.id AND m.status = 'accepted'
        JOIN public.reminder_targets t ON t.reminder_id = r.id AND t.member_id = l.member_id
        WHERE l.status = ${REMINDER_LOG_DUE} AND l.scheduled_at < ${cutoff}
          AND (r.cancelled_through IS NULL OR l.scheduled_at > r.cancelled_through)
        ORDER BY l.scheduled_at, l.id
        LIMIT ${limit}
        FOR UPDATE OF l SKIP LOCKED
      )
      UPDATE public.reminder_logs l
      SET status = ${REMINDER_LOG_MISSED}, notification_processed_at = NULL
      FROM eligible WHERE l.id = eligible.id AND l.status = ${REMINDER_LOG_DUE}
      RETURNING l.id
    `);
    return missed.map(({ id }) => id);
  }

  /**
   * Missed occurrences since [since] whose managers were not told yet, newest
   * first. An occurrence first claimed after the catch-up window was missed
   * by the server, not by the person, so nobody is told about it.
   */
  async listPendingMissedNotices(since: Date, limit: number) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT l.id
      FROM public.reminder_logs l
      JOIN public.reminders r ON r.id = l.reminder_id
      JOIN public.families f ON f.id = r.family_id AND f.status = 'active'
      WHERE l.status = ${REMINDER_LOG_MISSED}
        AND l.notification_processed_at IS NULL
        AND l.scheduled_at >= ${since}
        AND l.responded_at <= l.scheduled_at
          + ${REMINDER_CATCH_UP_WINDOW_MS}::double precision * interval '1 millisecond'
      ORDER BY l.scheduled_at DESC, l.id
      LIMIT ${limit}
    `);
    return rows.map(({ id }) => id);
  }

  findLogsForBroadcast(logIds: string[]) {
    return this.prisma.reminderLog.findMany({
      where: { id: { in: logIds } },
      select: {
        ...safeReminderLogSelect,
        reminder: {
          select: {
            creatorUserId: true,
            familyId: true,
            title: true,
            family: { select: { ownerUserId: true } },
          },
        },
      },
    });
  }

  /**
   * Users who see a member's reminder occurrences: managers of the family
   * (hired ones only within their care scope).
   */
  async managerUserIds(
    familyId: string,
    memberId: string,
    options: { alertsOnly?: boolean; creatorUserId?: string } = {},
  ) {
    const rows = await this.prisma.familyMember.findMany({
      where: {
        familyId,
        status: 'accepted',
        family: { status: 'active' },
        AND: [
          {
            OR: [
              { canManageCare: true },
              ...(options.creatorUserId
                ? [{ userId: options.creatorUserId }]
                : []),
            ],
          },
        ],
        // "Nhận cảnh báo" off (02.9): no missed-reminder alert.
        ...(options.alertsOnly
          ? { OR: [{ receivesAlerts: null }, { receivesAlerts: true }] }
          : {}),
      },
      select: {
        userId: true,
        isHired: true,
        careScopes: { select: { targetMemberId: true } },
        family: { select: { ownerUserId: true } },
      },
    });
    return rows
      .filter((row) => isWithinHiredScope(row, memberId))
      .map((row) => row.userId);
  }

  /**
   * What the member is to each family member, by user id ("Bà nội"). Only
   * a nicer name: a failure gives no words.
   */
  async kinshipWords(memberId: string): Promise<Map<string, KinshipCode>> {
    try {
      return await kinshipWordsFor(this.prisma, { memberId });
    } catch {
      return new Map();
    }
  }

  /** Reminders and their logs that can appear on one agenda day. */
  listAgendaReminders(userId: string, start: Date, end: Date) {
    return this.prisma.reminder.findMany({
      where: {
        AND: [
          visibleReminderWhere(userId),
          {
            OR: [
              { isActive: true, nextOccurrenceAt: { not: null, lt: end } },
              { logs: { some: { scheduledAt: { gte: start, lt: end } } } },
            ],
          },
        ],
      },
      select: {
        ...safeReminderSelect,
        cancelledThrough: true,
        logs: {
          where: { scheduledAt: { gte: start, lt: end } },
          select: {
            id: true,
            memberId: true,
            scheduledAt: true,
            status: true,
            completedAt: true,
            member: {
              select: {
                id: true,
                userId: true,
                displayName: true,
                status: true,
                profile: { select: { fullName: true, avatarUrl: true } },
              },
            },
          },
        },
      },
      orderBy: [{ id: 'asc' }],
      take: REMINDER_AGENDA_MAX_REMINDERS,
    });
  }

  /** The viewer's accepted memberships, to scope which members they see. */
  viewerMemberships(userId: string) {
    return this.prisma.familyMember.findMany({
      where: { userId, status: 'accepted', family: { status: 'active' } },
      select: {
        id: true,
        userId: true,
        familyId: true,
        canManageCare: true,
        isHired: true,
        careScopes: { select: { targetMemberId: true } },
        family: { select: { ownerUserId: true } },
      },
    });
  }

  /** Same rule as FamilyAccessService.canManage, on rows already loaded in the transaction. */
  /**
   * Oneself always; anyone else only as their manager holding the
   * "zones & reminders" right (screen 02.9; the owner always holds it).
   */
  private canTarget(
    actorUserId: string,
    actor: HiredScopeActor & {
      id: string;
      canManageCare: boolean | null;
      canManageZones: boolean | null;
    },
    target: {
      id: string;
      userId: string;
      isCareRecipient: boolean;
      profile: { dateOfBirth: Date | null };
    },
  ): boolean {
    if (target.id === actor.id) return true;
    return (
      holdsPermission(actor, 'canManageZones') &&
      this.canManageTarget(actorUserId, actor, target)
    );
  }

  private canManageTarget(
    actorUserId: string,
    manager: HiredScopeActor,
    target: {
      id: string;
      userId: string;
      isCareRecipient: boolean;
      profile: { dateOfBirth: Date | null };
    },
  ): boolean {
    return (
      target.userId !== actorUserId && isWithinHiredScope(manager, target.id)
    );
  }

  private async withSerializableRetry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (
          attempt + 1 >= REMINDER_TRANSACTION_RETRIES ||
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2034'
        ) {
          throw error;
        }
      }
    }
  }
}
