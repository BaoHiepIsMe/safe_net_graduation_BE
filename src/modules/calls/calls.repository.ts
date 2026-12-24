import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  CALL_TRANSACTION_RETRY_LIMIT,
  CallAction,
  CallStatus,
} from './calls.constants';
import type {
  CallCursor,
  CallHistoryQueryDto,
  CreateCallDto,
} from './dto/call.dto';

const safeCallSelect = {
  id: true,
  familyId: true,
  conversationId: true,
  callerUserId: true,
  calleeUserId: true,
  callType: true,
  status: true,
  createdAt: true,
  expiresAt: true,
  acceptedAt: true,
  deliveredAt: true,
  terminalAt: true,
  durationSeconds: true,
  updatedAt: true,
  caller: { select: { id: true, fullName: true, avatarUrl: true } },
  callee: { select: { id: true, fullName: true, avatarUrl: true } },
} as const;

const callMessageSelect = {
  id: true,
  conversationId: true,
  senderUserId: true,
  type: true,
  content: true,
  createdAt: true,
  sender: { select: { id: true, fullName: true, avatarUrl: true } },
  callLog: {
    select: {
      id: true,
      callType: true,
      status: true,
      durationSeconds: true,
    },
  },
} as const;

function formatCallDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m > 0) {
    return `${m} phút ${s.toString().padStart(2, '0')} giây`;
  }
  return `${s} giây`;
}

function formatCallSummary(
  callType: string,
  status: string,
  durationSeconds: number | null,
): string {
  const label = callType === 'video' ? 'Cuộc gọi video' : 'Cuộc gọi thoại';
  switch (status) {
    case 'missed':
      return 'Cuộc gọi nhỡ';
    case 'rejected':
      return 'Đã từ chối';
    case 'cancelled':
      return 'Đã hủy';
    case 'ended':
      return durationSeconds != null && durationSeconds > 0
        ? `${label} · ${formatCallDuration(durationSeconds)}`
        : label;
    default:
      return label;
  }
}

@Injectable()
export class CallsRepository {
  private readonly logger = new Logger(CallsRepository.name);
  constructor(private readonly prisma: PrismaService) {}

  async create(
    callerUserId: string,
    conversationId: string,
    dto: CreateCallDto,
    fingerprint: string,
    expiresAt: Date,
  ) {
    try {
      return await this.withRetry(() =>
        this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw(
              Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`call-request:${callerUserId}:${dto.clientRequestId}`}, 0))`,
            );
            const existing = await tx.callLog.findUnique({
              where: {
                callerUserId_clientRequestId: {
                  callerUserId,
                  clientRequestId: dto.clientRequestId,
                },
              },
              select: { ...safeCallSelect, requestFingerprint: true },
            });
            if (existing) {
              return existing.requestFingerprint === fingerprint
                ? { outcome: 'reused' as const, call: existing }
                : { outcome: 'conflict' as const };
            }

            const conversation = await tx.conversation.findFirst({
              where: {
                id: conversationId,
                family: { status: 'active' },
              },
              select: {
                id: true,
                familyId: true,
                type: true,
                members: {
                  where: { isActive: true },
                  select: {
                    userId: true,
                    profile: {
                      select: {
                        family_members_family_members_user_idToprofiles: {
                          where: { status: 'accepted' },
                          select: { familyId: true },
                        },
                      },
                    },
                  },
                },
              },
            });
            if (!conversation) return { outcome: 'forbidden' as const };
            if (conversation.type !== 'direct') {
              return { outcome: 'group' as const };
            }
            const eligible = conversation.members.filter((member) =>
              member.profile.family_members_family_members_user_idToprofiles.some(
                (membership) => membership.familyId === conversation.familyId,
              ),
            );
            if (
              eligible.length !== 2 ||
              !eligible.some((member) => member.userId === callerUserId)
            ) {
              return { outcome: 'forbidden' as const };
            }
            const calleeUserId = eligible.find(
              (member) => member.userId !== callerUserId,
            )?.userId;
            if (!calleeUserId || calleeUserId === callerUserId) {
              return { outcome: 'self' as const };
            }
            const users = [callerUserId, calleeUserId].sort();
            for (const userId of users) {
              await tx.$queryRaw(
                Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`call-participant:${userId}`}, 0))`,
              );
            }
            const call = await tx.callLog.create({
              data: {
                familyId: conversation.familyId,
                conversationId,
                callerUserId,
                calleeUserId,
                clientRequestId: dto.clientRequestId,
                requestFingerprint: fingerprint,
                callType: dto.callType,
                status: 'ringing',
                expiresAt,
                activeParticipants: {
                  create: users.map((userId) => ({ userId })),
                },
              },
              select: safeCallSelect,
            });
            return { outcome: 'created' as const, call };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return { outcome: 'busy' as const };
      }
      throw error;
    }
  }

  transition(userId: string, callId: string, action: CallAction, now: Date) {
    return this.withRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`call-transition:${callId}`}, 0))`,
          );
          const call = await tx.callLog.findFirst({
            where: {
              id: callId,
              OR: [{ callerUserId: userId }, { calleeUserId: userId }],
            },
            select: safeCallSelect,
          });
          if (!call) return { outcome: 'not_found' as const };

          const target = this.targetStatus(action);
          if (call.status === target) {
            return this.actorAllowed(call, userId, action)
              ? { outcome: 'unchanged' as const, call }
              : { outcome: 'forbidden' as const };
          }
          if (!this.actorAllowed(call, userId, action)) {
            return { outcome: 'forbidden' as const };
          }
          if (
            (action === 'accept' || action === 'reject') &&
            !(await this.currentlyAuthorized(tx, call))
          ) {
            return { outcome: 'forbidden' as const };
          }
          if (call.status === 'ringing' && call.expiresAt <= now) {
            const expired = await tx.callLog.update({
              where: { id: call.id },
              data: { status: 'missed', terminalAt: now, updatedAt: now },
              select: safeCallSelect,
            });
            const callMessage = await this.createCallMessageTx(tx, expired);
            return { outcome: 'expired' as const, call: expired, callMessage };
          }
          if (!this.allowedTransition(call.status as CallStatus, target)) {
            return { outcome: 'invalid_state' as const, call };
          }
          const terminal = ['rejected', 'cancelled', 'ended'].includes(target);
          const durationSeconds =
            target === 'ended' && call.acceptedAt
              ? Math.max(
                  0,
                  Math.floor(
                    (now.getTime() - call.acceptedAt.getTime()) / 1000,
                  ),
                )
              : null;
          const updated = await tx.callLog.update({
            where: { id: call.id },
            data: {
              status: target,
              acceptedAt: target === 'accepted' ? now : call.acceptedAt,
              terminalAt: terminal ? now : call.terminalAt,
              ...(target === 'ended' ? { durationSeconds } : {}),
              updatedAt: now,
            },
            select: safeCallSelect,
          });
          const callMessage = terminal
            ? await this.createCallMessageTx(tx, updated)
            : null;
          return { outcome: 'updated' as const, call: updated, callMessage };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  /**
   * The callee's phone received the ringing Call. Set once; a Call that no
   * longer rings is left as is.
   */
  async markDelivered(userId: string, callId: string, now: Date) {
    const call = await this.prisma.callLog.findFirst({
      where: {
        id: callId,
        OR: [{ callerUserId: userId }, { calleeUserId: userId }],
      },
      select: safeCallSelect,
    });
    if (!call) return { outcome: 'not_found' as const };
    if (call.calleeUserId !== userId) return { outcome: 'forbidden' as const };
    if (call.status !== 'ringing' || call.deliveredAt) {
      return { outcome: 'unchanged' as const, call };
    }
    const { count } = await this.prisma.callLog.updateMany({
      where: { id: call.id, status: 'ringing', deliveredAt: null },
      data: { deliveredAt: now, updatedAt: now },
    });
    const current = await this.prisma.callLog.findUniqueOrThrow({
      where: { id: call.id },
      select: safeCallSelect,
    });
    return {
      outcome: count > 0 ? ('updated' as const) : ('unchanged' as const),
      call: current,
    };
  }

  listOwned(userId: string, query: CallHistoryQueryDto, cursor?: CallCursor) {
    return this.prisma.callLog.findMany({
      where: {
        OR: [{ callerUserId: userId }, { calleeUserId: userId }],
        ...(cursor
          ? {
              AND: [
                {
                  OR: [
                    { createdAt: { lt: cursor.createdAt } },
                    { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                  ],
                },
              ],
            }
          : {}),
      },
      select: safeCallSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  findOwned(userId: string, callId: string) {
    return this.prisma.callLog.findFirst({
      where: {
        id: callId,
        OR: [{ callerUserId: userId }, { calleeUserId: userId }],
      },
      select: safeCallSelect,
    });
  }

  async resolveCurrentParticipants(callId: string) {
    const call = await this.prisma.callLog.findUnique({
      where: { id: callId },
      select: safeCallSelect,
    });
    if (!call || !(await this.currentlyAuthorized(this.prisma, call))) {
      return null;
    }
    return { call, userIds: [call.callerUserId, call.calleeUserId] };
  }

  async authorizeSignal(userId: string, callId: string, signalType: string) {
    const call = await this.prisma.callLog.findFirst({
      where: {
        id: callId,
        OR: [{ callerUserId: userId }, { calleeUserId: userId }],
      },
      select: safeCallSelect,
    });
    if (!call || !(await this.currentlyAuthorized(this.prisma, call))) {
      return null;
    }
    if (!['ringing', 'accepted'].includes(call.status)) return null;
    if (call.status === 'ringing') {
      if (signalType === 'offer' && call.callerUserId !== userId) return null;
      if (signalType === 'answer') return null;
      if (signalType === 'media_state') return null;
    }
    return {
      call,
      targetUserId:
        call.callerUserId === userId ? call.calleeUserId : call.callerUserId,
    };
  }

  async expireDue(now: Date, limit: number) {
    const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const due = await this.prisma.callLog.findMany({
      where: {
        OR: [
          { status: 'ringing', expiresAt: { lte: now } },
          { status: 'accepted', acceptedAt: { lte: cutoff } },
        ],
      },
      select: { id: true, status: true, acceptedAt: true },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    const expired = [];
    for (const item of due) {
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`call-transition:${item.id}`}, 0))`,
          );
          const updated =
            item.status === 'accepted' && item.acceptedAt
              ? await tx.callLog.updateMany({
                  where: {
                    id: item.id,
                    status: 'accepted',
                    acceptedAt: { lte: cutoff },
                  },
                  data: {
                    status: 'ended',
                    durationSeconds: Math.floor(
                      (now.getTime() - item.acceptedAt.getTime()) / 1000,
                    ),
                    terminalAt: now,
                    updatedAt: now,
                  },
                })
              : await tx.callLog.updateMany({
                  where: {
                    id: item.id,
                    status: 'ringing',
                    expiresAt: { lte: now },
                  },
                  data: { status: 'missed', terminalAt: now, updatedAt: now },
                });
          if (updated.count !== 1) return null;
          const call = await tx.callLog.findUnique({
            where: { id: item.id },
            select: safeCallSelect,
          });
          if (!call) return null;
          const callMessage = await this.createCallMessageTx(tx, call);
          return { ...call, callMessage };
        });
        if (result) expired.push(result);
      } catch {
        this.logger.warn(
          'Call timeout transaction failed, will retry on next sweep',
        );
      }
    }
    return expired;
  }

  private async createCallMessageTx(
    tx: Prisma.TransactionClient,
    call: {
      id: string;
      conversationId: string;
      callerUserId: string;
      callType: string;
      status: string;
      durationSeconds?: number | null;
    },
  ) {
    if (!tx.message) return null;
    const existing = await tx.message.findUnique({
      where: { callLogId: call.id },
      select: callMessageSelect,
    });
    if (existing) return null;
    const content = formatCallSummary(
      call.callType,
      call.status,
      call.durationSeconds ?? null,
    );
    const fingerprint = createHash('sha256')
      .update(`call-message:${call.id}`)
      .digest('hex');
    const message = await tx.message.create({
      data: {
        conversationId: call.conversationId,
        senderUserId: call.callerUserId,
        clientMessageId: randomUUID(),
        requestFingerprint: fingerprint,
        type: 'call',
        content,
        callLogId: call.id,
      },
      select: callMessageSelect,
    });
    if (tx.conversation?.update) {
      await tx.conversation.update({
        where: { id: call.conversationId },
        data: { updatedAt: message.createdAt },
      });
    }
    return message;
  }

  private currentlyAuthorized(
    tx: Prisma.TransactionClient | PrismaService,
    call: {
      conversationId: string;
      familyId: string;
      callerUserId: string;
      calleeUserId: string;
    },
  ) {
    return tx.conversation.findFirst({
      where: {
        id: call.conversationId,
        familyId: call.familyId,
        type: 'direct',
        family: { status: 'active' },
        AND: [
          {
            members: {
              some: {
                userId: call.callerUserId,
                isActive: true,
                profile: {
                  family_members_family_members_user_idToprofiles: {
                    some: { familyId: call.familyId, status: 'accepted' },
                  },
                },
              },
            },
          },
          {
            members: {
              some: {
                userId: call.calleeUserId,
                isActive: true,
                profile: {
                  family_members_family_members_user_idToprofiles: {
                    some: { familyId: call.familyId, status: 'accepted' },
                  },
                },
              },
            },
          },
        ],
      },
      select: { id: true },
    });
  }

  private targetStatus(action: CallAction): CallStatus {
    return {
      accept: 'accepted',
      reject: 'rejected',
      cancel: 'cancelled',
      end: 'ended',
    }[action] as CallStatus;
  }

  private actorAllowed(call: any, userId: string, action: CallAction) {
    if (action === 'accept' || action === 'reject') {
      return call.calleeUserId === userId;
    }
    if (action === 'cancel') return call.callerUserId === userId;
    return call.callerUserId === userId || call.calleeUserId === userId;
  }

  private allowedTransition(from: CallStatus, to: CallStatus) {
    return (
      (from === 'ringing' &&
        ['accepted', 'rejected', 'cancelled'].includes(to)) ||
      (from === 'accepted' && to === 'ended')
    );
  }

  private async withRetry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= CALL_TRANSACTION_RETRY_LIMIT; attempt++) {
      try {
        return await work();
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034';
        if (!retryable || attempt === CALL_TRANSACTION_RETRY_LIMIT) throw error;
      }
    }
    throw new Error('Unreachable Call transaction retry state');
  }
}
