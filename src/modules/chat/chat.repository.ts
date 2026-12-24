import { serializableWrite } from '../../infrastructure/database/serializable-write';
import {
  requestFingerprint,
  verifyFingerprint,
} from '../../common/utils/request-fingerprint';
import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import { ConflictError } from '../../common/errors/app.error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import type {
  ChatCursor,
  ChatListQueryDto,
  ChatSearchQueryDto,
  MessageHistoryQueryDto,
  CreateGroupDto,
  SendMessageDto,
} from './dto/chat.dto';
import {
  CHAT_TRANSACTION_RETRY_LIMIT,
  NOTIFICATION_SOURCE_MESSAGE,
  UNSENT_MESSAGE_PLACEHOLDER,
} from './chat.constants';

const messageSelect = {
  clientMessageId: true,
  id: true,
  conversationId: true,
  senderUserId: true,
  type: true,
  content: true,
  mediaUrl: true,
  mediaDurationMs: true,
  replyToMessageId: true,
  deletedAt: true,
  editedAt: true,
  isForwarded: true,
  locationExpiresAt: true,
  locationStoppedAt: true,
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
  replyTo: {
    select: {
      id: true,
      type: true,
      content: true,
      createdAt: true,
      deletedAt: true,
      sender: { select: { id: true, fullName: true } },
    },
  },
  reactions: {
    select: { userId: true, emoji: true },
    orderBy: { createdAt: 'asc' },
  },
} as const;

const visibleTo = (userId: string) => ({
  privateHides: { none: { userId } },
});

const messageSelectFor = (userId: string) => ({
  ...messageSelect,
  replyTo: {
    select: {
      ...messageSelect.replyTo.select,
      privateHides: { where: { userId }, select: { userId: true }, take: 1 },
    },
  },
});

type HistoryAccess = { joinedAt: Date; historyClearedAt?: Date | null };

function historyStart(access: HistoryAccess): Date {
  const clearedAt = access.historyClearedAt;
  return clearedAt && clearedAt > access.joinedAt ? clearedAt : access.joinedAt;
}

function filterReply<
  T extends { replyTo: { createdAt: Date; privateHides?: unknown[] } | null },
>(message: T, access: HistoryAccess): T {
  return message.replyTo &&
    (message.replyTo.createdAt < historyStart(access) ||
      message.replyTo.privateHides?.length)
    ? { ...message, replyTo: null }
    : message;
}

@Injectable()
export class ChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  getOrCreateDirect(
    actorUserId: string,
    familyId: string,
    targetMemberId: string,
  ) {
    return this.withRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const [actor, target] = await Promise.all([
            tx.familyMember.findFirst({
              where: {
                familyId,
                userId: actorUserId,
                status: 'accepted',
                family: { status: 'active' },
              },
              select: { id: true, userId: true },
            }),
            tx.familyMember.findFirst({
              where: {
                id: targetMemberId,
                familyId,
                status: 'accepted',
                family: { status: 'active' },
              },
              select: { id: true, userId: true },
            }),
          ]);
          if (!actor || !target) return { outcome: 'forbidden' as const };
          if (actor.userId === target.userId)
            return { outcome: 'self' as const };
          const directKey = [actor.userId, target.userId].sort().join(':');
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`direct:${familyId}:${directKey}`}, 0))`,
          );
          const existing = await tx.conversation.findUnique({
            where: { familyId_directKey: { familyId, directKey } },
            select: { id: true },
          });
          if (existing) {
            return {
              outcome: 'existing' as const,
              conversationId: existing.id,
            };
          }
          const conversation = await tx.conversation.create({
            data: {
              familyId,
              type: 'direct',
              directKey,
              members: {
                create: [{ userId: actor.userId }, { userId: target.userId }],
              },
            },
            select: { id: true },
          });
          return {
            outcome: 'created' as const,
            conversationId: conversation.id,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  createGroup(actorUserId: string, familyId: string, dto: CreateGroupDto) {
    const fingerprint = requestFingerprint({
      familyId,
      ...dto,
      memberIds: [...dto.memberIds].sort(),
    });
    return serializableWrite(
      this.prisma,
      async (tx) => {
        const manager = await tx.familyMember.findFirst({
          where: {
            familyId,
            userId: actorUserId,
            status: 'accepted',
            family: { status: 'active' },
            OR: [
              { canManageCare: true, isHired: false },
              { family: { ownerUserId: actorUserId } },
            ],
          },
          select: { id: true, userId: true },
        });
        if (!manager) return { outcome: 'forbidden' as const };
        if (dto.clientRequestId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`group-create:${actorUserId}:${dto.clientRequestId}`}, 0))`,
          );
          const existing = await tx.conversation.findUnique({
            where: {
              creatorUserId_clientRequestId: {
                creatorUserId: actorUserId,
                clientRequestId: dto.clientRequestId,
              },
            },
            select: { id: true, familyId: true, requestFingerprint: true },
          });
          if (existing) {
            verifyFingerprint(existing.requestFingerprint, fingerprint);
            const access = await this.getAccess(actorUserId, existing.id, tx);
            if (!access) return { outcome: 'forbidden' as const };
            return { outcome: 'created' as const, conversationId: existing.id };
          }
        }
        const targets = await tx.familyMember.findMany({
          where: {
            id: { in: dto.memberIds },
            familyId,
            status: 'accepted',
            family: { status: 'active' },
          },
          select: { id: true, userId: true },
        });
        if (targets.length !== dto.memberIds.length) {
          return { outcome: 'invalid_target' as const };
        }
        const userIds = [
          ...new Set([actorUserId, ...targets.map((x) => x.userId)]),
        ];
        const conversation = await tx.conversation.create({
          data: {
            familyId,
            clientRequestId: dto.clientRequestId,
            requestFingerprint: dto.clientRequestId ? fingerprint : null,
            title: dto.title,
            type: 'group',
            creatorUserId: actorUserId,
            members: {
              create: userIds.map((userId) => ({
                userId,
                isGroupAdmin: userId === actorUserId,
              })),
            },
          },
          select: { id: true },
        });
        return { outcome: 'created' as const, conversationId: conversation.id };
      },
      true,
    );
  }

  async listVisible(
    userId: string,
    query: ChatListQueryDto,
    cursor?: ChatCursor,
  ) {
    const rows = await this.prisma.conversationMember.findMany({
      where: {
        userId,
        isActive: true,
        hiddenAt: null,
        ...(cursor
          ? {
              OR: [
                ...(cursor.pinnedAt
                  ? [{ pinnedAt: null }, { pinnedAt: { lt: cursor.pinnedAt } }]
                  : []),
                {
                  pinnedAt: cursor.pinnedAt ?? null,
                  conversation: {
                    OR: [
                      { updatedAt: { lt: cursor.createdAt } },
                      { updatedAt: cursor.createdAt, id: { lt: cursor.id } },
                    ],
                  },
                },
              ],
            }
          : {}),
        conversation: {
          family: {
            status: 'active',
            members: { some: { userId, status: 'accepted' } },
          },
        },
      },
      select: {
        joinedAt: true,
        historyClearedAt: true,
        hiddenMessageVersion: true,
        pinnedAt: true,
        mutedUntil: true,
        lastReadMessageId: true,
        lastReadMessageCreatedAt: true,
        conversation: {
          select: {
            id: true,
            familyId: true,
            type: true,
            title: true,
            creator: { select: { id: true, fullName: true } },
            createdAt: true,
            updatedAt: true,
            messages: {
              where: visibleTo(userId),
              select: messageSelectFor(userId),
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
            },
          },
        },
      },
      orderBy: [
        { pinnedAt: { sort: 'desc', nulls: 'last' } },
        { conversation: { updatedAt: 'desc' } },
        { conversation: { id: 'desc' } },
      ],
      take: query.limit + 1,
    });
    const ids = rows.map((row) => row.conversation.id);
    const [counts, participants] = await Promise.all([
      this.unreadCounts(userId, ids),
      this.currentParticipants(ids),
    ]);
    return rows.map((row) => ({
      ...row,
      conversation: {
        ...row.conversation,
        messages: row.conversation.messages
          .filter((message) => message.createdAt >= historyStart(row))
          .map((message) => filterReply(message, row)),
        members: participants.get(row.conversation.id) ?? [],
      },
      unreadCount: counts.get(row.conversation.id) ?? 0,
    }));
  }

  async detail(userId: string, conversationId: string) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return null;
    const members = await this.listCurrentMembers(
      conversationId,
      access.conversation.familyId,
    );
    const unreadCount = await this.countUnread(userId, access);
    return {
      access: {
        ...access,
        conversation: {
          ...access.conversation,
          messages: access.conversation.messages
            .filter((message) => message.createdAt >= historyStart(access))
            .map((message) => filterReply(message, access)),
        },
      },
      members,
      unreadCount,
    };
  }

  async listMembers(userId: string, conversationId: string) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return null;
    return this.listCurrentMembers(
      conversationId,
      access.conversation.familyId,
    );
  }

  renameGroup(userId: string, conversationId: string, title: string) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.getAccess(userId, conversationId, tx);
      if (!access || !(await this.getManagedGroup(userId, conversationId, tx)))
        return false;
      await tx.conversation.update({
        where: { id: conversationId },
        data: { title },
      });
      return true;
    });
  }

  leaveGroup(userId: string, conversationId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, conversationId);
      const access = await this.getAccess(userId, conversationId, tx);
      if (!access || access.conversation.type !== 'group') return null;
      // The database checks the sender's active membership on every insert.
      // Record the event before revoking it; both writes commit together.
      const message = await this.appendMembershipEvent(
        tx,
        conversationId,
        userId,
        'member_left',
      );
      const removed = await tx.conversationMember.updateMany({
        where: { id: access.id, isActive: true },
        data: { isActive: false, removedAt: new Date(), isGroupAdmin: false },
      });
      if (!removed.count) {
        // Reject the transaction so the event cannot survive a failed leave.
        throw new ConflictError(
          'Group membership changed while leaving',
          ErrorCode.CONVERSATION_INVALID_STATE,
        );
      }
      if (access.isGroupAdmin) {
        await this.transferGroupAdmin(
          tx,
          conversationId,
          access.conversation.familyId,
          access.conversation.family.ownerUserId,
        );
      }
      return message;
    });
  }

  private async transferGroupAdmin(
    tx: Prisma.TransactionClient,
    conversationId: string,
    familyId: string,
    ownerUserId: string,
  ) {
    // The group role is assigned only to people who already have the
    // family's chat-management permission.
    const successor = await tx.conversationMember.findFirst({
      where: {
        conversationId,
        isActive: true,
        profile: {
          family_members_family_members_user_idToprofiles: {
            some: {
              familyId,
              status: 'accepted',
              OR: [
                { canManageCare: true, isHired: false },
                { userId: ownerUserId },
              ],
            },
          },
        },
      },
      orderBy: [
        { isGroupAdmin: 'desc' },
        { joinedAt: 'asc' },
        { userId: 'asc' },
      ],
      select: { id: true },
    });
    if (successor) {
      await tx.conversationMember.updateMany({
        where: { id: successor.id, isActive: true },
        data: { isGroupAdmin: true },
      });
    }
  }

  async clearHistory(userId: string, conversationId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, conversationId);
      const access = await this.getAccess(userId, conversationId, tx);
      if (!access) return null;
      // Store a millisecond boundary shared by PostgreSQL and the mobile API.
      const rows = await tx.$queryRaw<{ historyClearedAt: Date }[]>(Prisma.sql`
        WITH boundary AS (
          SELECT date_trunc('milliseconds', clock_timestamp()) AS at
        )
        UPDATE public.conversation_members cm
        SET history_cleared_at = GREATEST(cm.history_cleared_at, boundary.at + interval '1 millisecond'),
            hidden_at = CASE WHEN ${access.conversation.type === 'direct'}
                             THEN boundary.at ELSE cm.hidden_at END,
            pinned_at = CASE WHEN ${access.conversation.type === 'direct'}
                             THEN NULL ELSE cm.pinned_at END
        FROM boundary
        WHERE cm.id = ${access.id}::uuid AND cm.is_active
        RETURNING cm.history_cleared_at AS "historyClearedAt"
      `);
      return rows[0] ?? null;
    });
  }

  async setPreferences(
    userId: string,
    conversationId: string,
    data: {
      pinnedAt?: Date | null;
      mutedUntil?: Date | null;
      hiddenAt?: Date | null;
    },
  ) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return false;
    const result = await this.prisma.conversationMember.updateMany({
      where: { id: access.id, isActive: true },
      data: { ...data, ...(data.hiddenAt ? { pinnedAt: null } : {}) },
    });
    return result.count > 0;
  }

  async hideMessageForSelf(userId: string, messageId: string) {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.message.findUnique({
        where: { id: messageId },
        select: { conversationId: true, createdAt: true },
      });
      if (!message) return null;
      await this.lockConversation(tx, message.conversationId);
      const access = await this.getAccess(userId, message.conversationId, tx);
      if (!access || message.createdAt < historyStart(access)) return null;

      const hide = await tx.conversationMessageHide.createMany({
        data: [{ userId, messageId }],
        skipDuplicates: true,
      });
      const membership = hide.count
        ? await tx.conversationMember.update({
            where: { id: access.id },
            data: { hiddenMessageVersion: { increment: 1 } },
            select: { hiddenMessageVersion: true },
          })
        : access;
      return {
        conversationId: message.conversationId,
        messageId,
        hiddenMessageVersion: membership.hiddenMessageVersion,
      };
    });
  }

  async pinnedMessages(userId: string, conversationId: string) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return null;
    const pins = await this.prisma.conversationMessagePin.findMany({
      where: {
        conversationId,
        message: {
          ...visibleTo(userId),
          deletedAt: null,
          createdAt: { gte: historyStart(access) },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { slot: 'desc' }],
      select: { message: { select: messageSelectFor(userId) } },
    });
    return pins.map((pin) => filterReply(pin.message, access));
  }

  setMessagePin(
    userId: string,
    conversationId: string,
    messageId: string,
    pin: boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Lock before reading slots so simultaneous requests share the same limit.
      await this.lockConversation(tx, conversationId);
      const access = await this.getAccess(userId, conversationId, tx);
      if (
        !access ||
        (access.conversation.type === 'group' &&
          !(await this.getManagedGroup(userId, conversationId, tx)))
      )
        return 'forbidden';
      const target = await tx.message.findFirst({
        where: {
          id: messageId,
          conversationId,
          ...visibleTo(userId),
          deletedAt: null,
          type: { not: 'system' },
          createdAt: { gte: historyStart(access) },
        },
        select: { id: true },
      });
      if (!target) return 'not_found';
      if (!pin) {
        await tx.conversationMessagePin.deleteMany({
          where: { conversationId, messageId },
        });
        return 'ok';
      }
      // Reclaim slots whose message has since been recalled.
      await tx.conversationMessagePin.deleteMany({
        where: { conversationId, message: { deletedAt: { not: null } } },
      });
      const slots = await tx.conversationMessagePin.findMany({
        where: { conversationId },
      });
      if (slots.some((item) => item.messageId === messageId)) return 'ok';
      const free = [1, 2, 3].find(
        (slot) => !slots.some((item) => item.slot === slot),
      );
      if (!free) return 'limit';
      await tx.conversationMessagePin.create({
        data: { conversationId, messageId, slot: free },
      });
      return 'ok';
    });
  }

  async editText(userId: string, messageId: string, content: string) {
    return this.prisma.$transaction(async (tx) => {
      const original = await this.visibleMessage(userId, messageId, tx);
      if (!original) return { outcome: 'not_found' as const };
      if (original.senderUserId !== userId)
        return { outcome: 'forbidden' as const };
      if (original.type !== 'text') return { outcome: 'unsupported' as const };
      if (original.content === content)
        return { outcome: 'updated' as const, message: original };
      const update = await tx.message.updateMany({
        where: {
          id: messageId,
          deletedAt: null,
          senderUserId: userId,
          type: 'text',
        },
        data: { content, editedAt: new Date() },
      });
      if (update.count === 0) return { outcome: 'not_found' as const };
      const message = await tx.message.findUniqueOrThrow({
        where: { id: messageId },
        select: messageSelect,
      });
      return {
        outcome: 'updated' as const,
        message: { ...message, replyTo: original.replyTo },
      };
    });
  }

  private async visibleMessage(
    userId: string,
    messageId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const message = await tx.message.findUnique({
      where: { id: messageId, ...visibleTo(userId) },
      select: messageSelectFor(userId),
    });
    if (!message || message.deletedAt) return null;
    const access = await this.getAccess(userId, message.conversationId, tx);
    return access && message.createdAt >= historyStart(access)
      ? filterReply(message, access)
      : null;
  }

  forwardMessage(
    userId: string,
    messageId: string,
    conversationId: string,
    clientMessageId: string,
    fingerprint: string,
  ) {
    return this.appendSpecial(
      userId,
      conversationId,
      clientMessageId,
      fingerprint,
      async (tx) => {
        const source = await this.visibleMessage(userId, messageId, tx);
        if (!source || !['text', 'image', 'audio'].includes(source.type))
          return null;
        return {
          type: source.type,
          content: source.content,
          mediaUrl: source.mediaUrl,
          mediaDurationMs: source.mediaDurationMs,
          isForwarded: true,
        };
      },
    );
  }

  startLocationShare(
    userId: string,
    conversationId: string,
    clientMessageId: string,
    fingerprint: string,
  ) {
    return this.appendSpecial(
      userId,
      conversationId,
      clientMessageId,
      fingerprint,
      async (tx, familyId) => {
        if (!(await this.canShareLocation(userId, familyId, tx))) return null;
        const now = new Date();
        const place = await this.sharedPlace(userId, conversationId, tx);
        return {
          type: 'location',
          content: place
            ? `Chia sẻ vị trí trực tiếp · ${place.name} (Bán kính ${place.radius}m)`
            : 'Chia sẻ vị trí trực tiếp',
          createdAt: now,
          locationExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        };
      },
    );
  }

  /**
   * The smallest safe zone the sender is in now. The text outlives the share,
   * so it is left out unless every other member may see the sender's location.
   */
  private async sharedPlace(
    userId: string,
    conversationId: string,
    tx: Prisma.TransactionClient,
  ) {
    const rows = await tx.$queryRaw<{ name: string; radius: number }[]>(
      Prisma.sql`
      SELECT btrim(g.name) AS name, g.radius_meters AS radius
      FROM public.conversations c
      JOIN public.families f ON f.id = c.family_id
      JOIN public.family_members author ON author.family_id = f.id AND author.user_id = ${userId}::uuid
        AND author.status = 'accepted' AND author.location_sharing_enabled
      JOIN public.user_settings settings ON settings.user_id = author.user_id AND settings.location_sharing_enabled
      JOIN public.current_locations l ON l.user_id = author.user_id
        AND l.recorded_at >= clock_timestamp() - INTERVAL '5 minutes'
      JOIN public.geofence_states s ON s.member_id = author.id AND s.is_inside
      JOIN public.geofences g ON g.id = s.geofence_id AND g.family_id = f.id AND g.is_active
      WHERE c.id = ${conversationId}::uuid AND btrim(g.name) <> ''
        AND NOT EXISTS (
          SELECT 1 FROM public.conversation_members v
          LEFT JOIN public.family_members viewer ON viewer.family_id = f.id
            AND viewer.user_id = v.user_id AND viewer.status = 'accepted'
          WHERE v.conversation_id = c.id AND v.is_active AND v.user_id <> author.user_id
            AND (viewer.id IS NULL
              OR (viewer.is_hired AND NOT EXISTS (
                SELECT 1 FROM public.family_member_care_scopes scope
                WHERE scope.member_id = viewer.id AND scope.target_member_id = author.id
              ))
              OR (viewer.can_manage_care AND viewer.can_view_location IS NOT DISTINCT FROM false
                AND f.owner_user_id <> viewer.user_id)
              OR (settings.location_visibility = 'selected' AND NOT EXISTS (
                SELECT 1 FROM public.location_share_viewers p
                WHERE p.owner_user_id = author.user_id AND p.viewer_user_id = v.user_id
              )))
        )
      ORDER BY g.radius_meters, g.id LIMIT 1
    `,
    );
    return rows[0] ?? null;
  }

  private async appendSpecial(
    userId: string,
    conversationId: string,
    clientMessageId: string,
    fingerprint: string,
    data: (
      tx: Prisma.TransactionClient,
      familyId: string,
    ) => Promise<{
      type: string;
      content: string;
      mediaUrl?: string | null;
      mediaDurationMs?: number | null;
      isForwarded?: boolean;
      locationExpiresAt?: Date;
      createdAt?: Date;
    } | null>,
  ) {
    try {
      const result = await this.withRetry(() =>
        this.prisma.$transaction(
          async (tx) => {
            const access = await this.getAccess(userId, conversationId, tx);
            if (!access) return { outcome: 'forbidden' as const };
            const existing = await this.findClientMessage(
              userId,
              conversationId,
              clientMessageId,
              tx,
            );
            if (existing)
              return this.reuseOutcome(existing, fingerprint, access);
            const fields = await data(tx, access.conversation.familyId);
            if (!fields) return { outcome: 'unavailable' as const };
            const message = await tx.message.create({
              data: {
                ...fields,
                conversationId,
                senderUserId: userId,
                clientMessageId,
                requestFingerprint: fingerprint,
                notificationDueAt: new Date(Date.now() + 30000),
              },
              select: messageSelect,
            });
            await tx.conversation.update({
              where: { id: conversationId },
              data: this.newMessageUpdate(message.createdAt),
            });
            return {
              outcome: 'created' as const,
              message,
              familyId: access.conversation.familyId,
            };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      );
      if (result.outcome !== 'created') return result;
      return {
        ...result,
        recipientUserIds: await this.messageRecipientUserIds(
          conversationId,
          result.familyId,
          result.message.createdAt,
        ),
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const access = await this.getAccess(userId, conversationId);
        if (!access) return { outcome: 'forbidden' as const };
        const existing = await this.findClientMessage(
          userId,
          conversationId,
          clientMessageId,
        );
        if (existing) return this.reuseOutcome(existing, fingerprint, access);
      }
      throw error;
    }
  }

  private async canShareLocation(
    userId: string,
    familyId: string,
    db: Prisma.TransactionClient | PrismaService,
  ) {
    const [membership, settings] = await Promise.all([
      db.familyMember.findFirst({
        where: {
          familyId,
          userId,
          status: 'accepted',
          locationSharingEnabled: true,
          family: { status: 'active' },
        },
        select: { id: true },
      }),
      db.userSetting.findUnique({
        where: { userId },
        select: { locationSharingEnabled: true },
      }),
    ]);
    return !!membership && settings?.locationSharingEnabled === true;
  }

  async currentSharedLocation(userId: string, messageId: string) {
    const message = await this.visibleMessage(userId, messageId);
    if (!message || message.type !== 'location') return null;
    if (
      !message.locationExpiresAt ||
      message.locationStoppedAt ||
      message.locationExpiresAt <= new Date()
    ) {
      return { active: false as const };
    }
    const access = await this.getAccess(userId, message.conversationId);
    if (
      !access ||
      !(await this.getAccess(message.senderUserId, message.conversationId)) ||
      !(await this.canShareLocation(
        message.senderUserId,
        access.conversation.familyId,
        this.prisma,
      ))
    )
      return null;
    // Re-check expiry and the stop marker in the coordinate query, so no
    // coordinate payload can outlive the signed-in viewer's active session.
    const rows = await this.prisma.$queryRaw<
      {
        latitude: number | null;
        longitude: number | null;
        recordedAt: Date | null;
      }[]
    >(Prisma.sql`
      SELECT l.latitude::float8 AS latitude, l.longitude::float8 AS longitude, l.recorded_at AS "recordedAt"
      FROM public.messages m
      LEFT JOIN public.current_locations l ON l.user_id = m.sender_id
        AND l.recorded_at >= m.created_at - INTERVAL '5 minutes'
      JOIN public.conversations c ON c.id = m.conversation_id
      JOIN public.families f ON f.id = c.family_id AND f.status = 'active'
      JOIN public.conversation_members v ON v.conversation_id = c.id AND v.user_id = ${userId}::uuid AND v.is_active
      JOIN public.family_members viewer ON viewer.family_id = f.id AND viewer.user_id = v.user_id AND viewer.status = 'accepted'
      JOIN public.family_members author ON author.family_id = f.id AND author.user_id = m.sender_id
        AND author.status = 'accepted' AND author.location_sharing_enabled
      JOIN public.user_settings settings ON settings.user_id = m.sender_id AND settings.location_sharing_enabled
      JOIN public.conversation_members sender ON sender.conversation_id = c.id AND sender.user_id = m.sender_id AND sender.is_active
      WHERE m.id = ${messageId}::uuid AND m.message_type = 'location' AND m.created_at >= v.joined_at AND m.deleted_at IS NULL
        AND (v.history_cleared_at IS NULL OR m.created_at >= v.history_cleared_at)
        AND NOT EXISTS (
          SELECT 1 FROM public.conversation_message_hides h
          WHERE h.user_id = v.user_id AND h.message_id = m.id
        )
        AND m.location_expires_at > clock_timestamp() AND m.location_stopped_at IS NULL
        AND (v.user_id = m.sender_id OR (
          (NOT viewer.is_hired OR EXISTS (
            SELECT 1 FROM public.family_member_care_scopes s
            WHERE s.member_id = viewer.id AND s.target_member_id = author.id
          ))
          AND (NOT viewer.can_manage_care OR viewer.can_view_location IS DISTINCT FROM false OR f.owner_user_id = viewer.user_id)
          AND (settings.location_visibility <> 'selected' OR EXISTS (
            SELECT 1 FROM public.location_share_viewers p
            WHERE p.owner_user_id = m.sender_id AND p.viewer_user_id = v.user_id
          ))
        ))
    `);
    const position = rows[0];
    if (!position) return null;
    return {
      active: true as const,
      expiresAt: message.locationExpiresAt,
      position:
        position.latitude === null || position.longitude === null
          ? null
          : position,
    };
  }

  async stopLocationShare(userId: string, messageId: string) {
    const message = await this.visibleMessage(userId, messageId);
    if (
      !message ||
      message.type !== 'location' ||
      message.senderUserId !== userId
    )
      return null;
    await this.prisma.message.updateMany({
      where: { id: messageId, senderUserId: userId, locationStoppedAt: null },
      data: { locationStoppedAt: new Date() },
    });
    return this.prisma.message.findUnique({
      where: { id: messageId },
      select: messageSelect,
    });
  }

  async searchMessages(
    userId: string,
    query: ChatSearchQueryDto,
    cursor?: ChatCursor,
  ) {
    const literal = query.query?.replace(/[\\%_]/g, '\\$&');
    const { conversationId, filter, since, until } = query;
    // Counting every conversation would be slow; later pages know the total.
    const total =
      conversationId && !cursor
        ? Prisma.sql`(count(*) OVER ())::int`
        : Prisma.sql`NULL::int`;
    return this.prisma.$queryRaw<
      {
        id: string;
        conversationId: string;
        conversationTitle: string | null;
        content: string;
        senderName: string;
        createdAt: Date;
        senderId: string;
        type: string;
        total: number | null;
      }[]
    >(Prisma.sql`
      SELECT m.id, m.conversation_id AS "conversationId", c.title AS "conversationTitle",
        m.content, p.full_name AS "senderName", m.created_at AS "createdAt",
        m.sender_id AS "senderId", m.message_type::text AS "type", ${total} AS "total"
      FROM public.conversation_members cm
      JOIN public.conversations c ON c.id = cm.conversation_id
      JOIN public.families f ON f.id = c.family_id AND f.status = 'active'
      JOIN public.family_members fm ON fm.family_id = f.id AND fm.user_id = cm.user_id AND fm.status = 'accepted'
      JOIN public.messages m ON m.conversation_id = c.id AND m.created_at >= cm.joined_at
      JOIN public.profiles p ON p.id = m.sender_id
      WHERE cm.user_id = ${userId}::uuid AND cm.is_active
        ${
          // A hidden conversation can still be opened and searched by itself.
          conversationId
            ? Prisma.sql`AND c.id = ${conversationId}::uuid`
            : Prisma.sql`AND cm.hidden_at IS NULL`
        }
        AND (cm.history_cleared_at IS NULL OR m.created_at >= cm.history_cleared_at)
        AND NOT EXISTS (
          SELECT 1 FROM public.conversation_message_hides h
          WHERE h.user_id = cm.user_id AND h.message_id = m.id
        )
        AND m.deleted_at IS NULL
        ${filter === 'text' ? Prisma.sql`AND m.message_type = 'text'` : Prisma.sql`AND m.message_type IN ('text', 'location')`}
        ${
          filter === 'pinned'
            ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM public.conversation_message_pins pin
          WHERE pin.message_id = m.id AND pin.conversation_id = c.id
        )`
            : Prisma.empty
        }
        ${since ? Prisma.sql`AND m.created_at >= ${new Date(since)}` : Prisma.empty}
        ${until ? Prisma.sql`AND m.created_at < ${new Date(until)}` : Prisma.empty}
        ${literal ? Prisma.sql`AND m.content ILIKE ${'%' + literal + '%'}` : Prisma.empty}
        ${cursor ? Prisma.sql`AND (m.created_at, m.id) < (${cursor.createdAt}, ${cursor.id}::uuid)` : Prisma.empty}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ${query.limit + 1}
    `);
  }

  private newMessageUpdate(createdAt: Date): Prisma.ConversationUpdateInput {
    return {
      updatedAt: createdAt,
      members: {
        updateMany: {
          where: { hiddenAt: { lt: createdAt } },
          data: { hiddenAt: null },
        },
      },
    };
  }

  private async lockConversation(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw(
      Prisma.sql`SELECT 1 FROM public.conversations WHERE id = ${id}::uuid FOR UPDATE`,
    );
  }

  private async appendMembershipEvent(
    tx: Prisma.TransactionClient,
    conversationId: string,
    memberUserId: string,
    event: 'member_added' | 'member_left',
    createdAt = new Date(),
  ) {
    const message = await tx.message.create({
      data: {
        conversationId,
        senderUserId: memberUserId,
        clientMessageId: randomUUID(),
        requestFingerprint: createHash('sha256').update(event).digest('hex'),
        type: 'system',
        content: event,
        createdAt,
      },
      select: messageSelect,
    });
    await tx.conversation.update({
      where: { id: conversationId },
      data: this.newMessageUpdate(message.createdAt),
    });
    return message;
  }

  addGroupMember(
    actorUserId: string,
    conversationId: string,
    memberId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, conversationId);
      const managed = await this.getManagedGroup(
        actorUserId,
        conversationId,
        tx,
      );
      if (!managed) return { outcome: 'forbidden' as const };
      const target = await tx.familyMember.findFirst({
        where: {
          id: memberId,
          familyId: managed.familyId,
          status: 'accepted',
          family: { status: 'active' },
        },
        select: { userId: true },
      });
      if (!target) return { outcome: 'invalid_target' as const };
      const existing = await tx.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId,
            userId: target.userId,
          },
        },
        select: { id: true, isActive: true },
      });
      if (existing?.isActive) return { outcome: 'exists' as const };
      const latest = await tx.message.findFirst({
        where: { conversationId },
        select: { id: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      const now = new Date();
      if (existing) {
        await tx.conversationMember.update({
          where: { id: existing.id },
          data: {
            isActive: true,
            joinedAt: now,
            removedAt: null,
            lastReadMessageId: latest?.id ?? null,
            lastReadMessageCreatedAt: latest?.createdAt ?? null,
            lastReadAt: latest ? now : null,
            lastDeliveredMessageId: latest?.id ?? null,
            lastDeliveredMessageCreatedAt: latest?.createdAt ?? null,
          },
        });
      } else {
        await tx.conversationMember.create({
          data: {
            conversationId,
            userId: target.userId,
            joinedAt: now,
            lastReadMessageId: latest?.id,
            lastReadMessageCreatedAt: latest?.createdAt,
            lastReadAt: latest ? now : null,
            lastDeliveredMessageId: latest?.id,
            lastDeliveredMessageCreatedAt: latest?.createdAt,
          },
        });
      }
      const message = await this.appendMembershipEvent(
        tx,
        conversationId,
        target.userId,
        'member_added',
        now,
      );
      return { outcome: 'added' as const, message };
    });
  }

  removeGroupMember(
    actorUserId: string,
    conversationId: string,
    memberId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, conversationId);
      const managed = await this.getManagedGroup(
        actorUserId,
        conversationId,
        tx,
      );
      if (!managed) return { outcome: 'forbidden' as const };
      const target = await tx.familyMember.findFirst({
        where: { id: memberId, familyId: managed.familyId },
        select: { userId: true },
      });
      if (!target || target.userId === actorUserId) {
        return { outcome: 'invalid_target' as const };
      }
      const membership = await tx.conversationMember.findFirst({
        where: { conversationId, userId: target.userId, isActive: true },
        select: { id: true, isGroupAdmin: true },
      });
      if (!membership) return { outcome: 'not_found' as const };
      await tx.conversationMember.update({
        where: { id: membership.id },
        data: { isActive: false, removedAt: new Date(), isGroupAdmin: false },
      });
      if (membership.isGroupAdmin)
        await this.transferGroupAdmin(
          tx,
          conversationId,
          managed.familyId,
          managed.family.ownerUserId,
        );
      return { outcome: 'removed' as const, removedUserId: target.userId };
    });
  }

  async hasAccess(userId: string, conversationId: string): Promise<boolean> {
    const access = await this.getAccess(userId, conversationId);
    return access !== null;
  }

  async sendMessage(
    userId: string,
    conversationId: string,
    dto: SendMessageDto,
    fingerprint: string,
  ) {
    try {
      const result = await this.withRetry(() =>
        this.prisma.$transaction(
          async (tx) => {
            const access = await this.getAccess(userId, conversationId, tx);
            if (!access) return { outcome: 'forbidden' as const };
            const existing = await this.findClientMessage(
              userId,
              conversationId,
              dto.clientMessageId,
              tx,
            );
            if (existing)
              return this.reuseOutcome(existing, fingerprint, access);
            if (dto.replyToMessageId) {
              // Only a live message the sender can see (sent after they joined).
              const target = await tx.message.findFirst({
                where: {
                  id: dto.replyToMessageId,
                  conversationId,
                  ...visibleTo(userId),
                  createdAt: { gte: historyStart(access) },
                  type: { not: 'system' },
                  deletedAt: null,
                },
                select: { id: true },
              });
              if (!target) return { outcome: 'invalid_reply' as const };
            }
            const type = dto.type ?? 'text';
            const fallbackContent =
              type === 'image'
                ? '📷 Ảnh'
                : type === 'audio'
                  ? '🎤 Tin nhắn thoại'
                  : (dto.content ?? '');
            const content =
              dto.content && dto.content.length > 0
                ? dto.content
                : fallbackContent;
            const message = await tx.message.create({
              data: {
                conversationId,
                senderUserId: userId,
                clientMessageId: dto.clientMessageId,
                requestFingerprint: fingerprint,
                notificationDueAt: new Date(Date.now() + 30000),
                type,
                content,
                mediaUrl: type === 'text' ? null : (dto.mediaPath ?? null),
                mediaDurationMs:
                  type === 'audio' ? (dto.durationMs ?? null) : null,
                replyToMessageId: dto.replyToMessageId ?? null,
              },
              select: messageSelectFor(userId),
            });
            await tx.conversation.update({
              where: { id: conversationId },
              data: this.newMessageUpdate(message.createdAt),
            });
            return {
              outcome: 'created' as const,
              message: filterReply(message, access),
              familyId: access.conversation.familyId,
            };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      );
      if (result.outcome !== 'created') return result;
      return {
        outcome: 'created' as const,
        message: result.message,
        recipientUserIds: await this.messageRecipientUserIds(
          conversationId,
          result.familyId,
          result.message.createdAt,
        ),
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const access = await this.getAccess(userId, conversationId);
        if (!access) return { outcome: 'forbidden' as const };
        const raced = await this.findClientMessage(
          userId,
          conversationId,
          dto.clientMessageId,
        );
        if (raced) return this.reuseOutcome(raced, fingerprint, access);
      }
      throw error;
    }
  }

  // Claim a bounded batch. An interrupted worker leaves a lease that expires.
  claimDueMessageNotifications() {
    return this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE public.messages SET notification_attempts = notification_attempts + 1,
        notification_due_at = now() + interval '2 minutes' * (1 << LEAST(notification_attempts, 5))
      WHERE id IN (
        SELECT id FROM public.messages WHERE notification_due_at <= now() AND notification_attempts < 8
        ORDER BY notification_due_at, id LIMIT 50 FOR UPDATE SKIP LOCKED
      ) RETURNING id
    `);
  }

  completeMessageNotification(id: string) {
    return this.prisma.message.updateMany({
      where: { id, notificationDueAt: { not: null } },
      data: { notificationDueAt: null },
    });
  }

  private findClientMessage(
    userId: string,
    conversationId: string,
    clientMessageId: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ) {
    return db.message.findUnique({
      where: {
        conversationId_senderUserId_clientMessageId: {
          conversationId,
          senderUserId: userId,
          clientMessageId,
        },
      },
      select: {
        ...messageSelectFor(userId),
        requestFingerprint: true,
        privateHides: { where: { userId }, select: { userId: true }, take: 1 },
      },
    });
  }

  private reuseOutcome<
    T extends {
      requestFingerprint: string | null;
      createdAt: Date;
      replyTo: { createdAt: Date } | null;
      privateHides?: unknown[];
    },
  >(existing: T, fingerprint: string, access: HistoryAccess) {
    return !existing.privateHides?.length &&
      existing.requestFingerprint === fingerprint &&
      existing.createdAt >= historyStart(access)
      ? { outcome: 'reused' as const, message: filterReply(existing, access) }
      : { outcome: 'conflict' as const };
  }

  private async messageRecipientUserIds(
    conversationId: string,
    familyId: string,
    visibleAt?: Date,
  ) {
    const recipients = await this.prisma.conversationMember.findMany({
      where: {
        conversationId,
        isActive: true,
        ...(visibleAt
          ? {
              joinedAt: { lte: visibleAt },
              OR: [
                { historyClearedAt: null },
                { historyClearedAt: { lte: visibleAt } },
              ],
            }
          : {}),
        profile: {
          family_members_family_members_user_idToprofiles: {
            some: {
              familyId,
              status: 'accepted',
              family: { status: 'active' },
            },
          },
        },
      },
      distinct: ['userId'],
      select: { userId: true },
    });
    return recipients.map((x) => x.userId);
  }

  async resolveConversationRecipients(
    conversationId: string,
    excludeUserId?: string,
    joinedBy?: Date,
    visibleMessageId?: string,
  ) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { familyId: true },
    });
    if (!conversation) return [];
    const recipients = await this.prisma.conversationMember.findMany({
      where: {
        conversationId,
        isActive: true,
        ...(joinedBy
          ? {
              joinedAt: { lte: joinedBy },
              OR: [
                { historyClearedAt: null },
                { historyClearedAt: { lte: joinedBy } },
              ],
            }
          : {}),
        profile: {
          ...(visibleMessageId
            ? { privateMessageHides: { none: { messageId: visibleMessageId } } }
            : {}),
          family_members_family_members_user_idToprofiles: {
            some: {
              familyId: conversation.familyId,
              status: 'accepted',
              family: { status: 'active' },
            },
          },
        },
      },
      distinct: ['userId'],
      select: { userId: true },
    });
    return recipients
      .map((x) => x.userId)
      .filter((id) => !excludeUserId || id !== excludeUserId);
  }

  async history(
    userId: string,
    conversationId: string,
    query: MessageHistoryQueryDto,
    cursor?: ChatCursor,
  ) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return { outcome: 'forbidden' as const };
    if (query.around) {
      const anchor = await this.prisma.message.findFirst({
        where: {
          id: query.around,
          conversationId,
          ...visibleTo(userId),
          createdAt: { gte: historyStart(access) },
          deletedAt: null,
        },
        select: { id: true, createdAt: true },
      });
      if (!anchor) return { outcome: 'anchor_not_found' as const };
      cursor = anchor;
    }
    const visible = {
      conversationId,
      ...visibleTo(userId),
      createdAt: { gte: historyStart(access) },
      ...(query.type ? { type: query.type, deletedAt: null } : {}),
    };
    const total =
      query.type && !cursor
        ? await this.prisma.message.count({ where: visible })
        : undefined;
    const messages = await this.prisma.message.findMany({
      where: {
        ...visible,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                {
                  createdAt: cursor.createdAt,
                  id: query.around ? { lte: cursor.id } : { lt: cursor.id },
                },
              ],
            }
          : {}),
      },
      select: messageSelectFor(userId),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    return {
      outcome: 'listed' as const,
      hiddenMessageVersion: access.hiddenMessageVersion,
      messages: messages.map((message) => filterReply(message, access)),
      total,
    };
  }

  /** Oldest first: the messages after [afterId] that the user may see. */
  async historyAfter(
    userId: string,
    conversationId: string,
    afterId: string,
    limit: number,
  ) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return { outcome: 'forbidden' as const };
    const anchor = await this.prisma.message.findFirst({
      where: {
        id: afterId,
        conversationId,
        ...visibleTo(userId),
        createdAt: { gte: historyStart(access) },
      },
      select: { id: true, createdAt: true },
    });
    if (!anchor) return { outcome: 'anchor_not_found' as const };
    const messages = await this.prisma.message.findMany({
      where: {
        conversationId,
        ...visibleTo(userId),
        createdAt: { gte: historyStart(access) },
        OR: [
          { createdAt: { gt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { gt: anchor.id } },
        ],
      },
      select: messageSelectFor(userId),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    return {
      outcome: 'listed' as const,
      hiddenMessageVersion: access.hiddenMessageVersion,
      messages: messages.map((message) => filterReply(message, access)),
    };
  }

  markRead(userId: string, conversationId: string, messageId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`conversation-read:${conversationId}:${userId}`}, 0))`,
      );
      const access = await this.getAccess(userId, conversationId, tx);
      if (!access) return { outcome: 'forbidden' as const };
      const message = await tx.message.findFirst({
        where: {
          id: messageId,
          conversationId,
          ...visibleTo(userId),
          createdAt: { gte: historyStart(access) },
        },
        select: { id: true, createdAt: true },
      });
      if (!message) return { outcome: 'not_found' as const };
      const currentTime = access.lastReadMessageCreatedAt;
      const currentId = access.lastReadMessageId;
      if (
        currentTime &&
        (message.createdAt < currentTime ||
          (message.createdAt.getTime() === currentTime.getTime() &&
            currentId &&
            message.id.localeCompare(currentId) <= 0))
      ) {
        return { outcome: 'unchanged' as const, access };
      }
      const updated = await tx.conversationMember.update({
        where: { id: access.id },
        data: {
          lastReadMessageId: message.id,
          lastReadMessageCreatedAt: message.createdAt,
          lastReadAt: new Date(),
        },
        select: {
          id: true,
          joinedAt: true,
          lastReadMessageId: true,
          lastReadMessageCreatedAt: true,
          lastReadAt: true,
          conversation: { select: { id: true, familyId: true } },
        },
      });
      return { outcome: 'updated' as const, access: updated };
    });
  }

  markDelivered(userId: string, conversationId: string, messageId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`conversation-delivered:${conversationId}:${userId}`}, 0))`,
      );
      const access = await this.getAccess(userId, conversationId, tx);
      if (!access) return { outcome: 'forbidden' as const };
      const message = await tx.message.findFirst({
        where: {
          id: messageId,
          conversationId,
          ...visibleTo(userId),
          createdAt: { gte: historyStart(access) },
        },
        select: { id: true, createdAt: true },
      });
      if (!message) return { outcome: 'not_found' as const };
      const currentTime = access.lastDeliveredMessageCreatedAt;
      const currentId = access.lastDeliveredMessageId;
      if (
        currentTime &&
        (message.createdAt < currentTime ||
          (message.createdAt.getTime() === currentTime.getTime() &&
            currentId &&
            message.id.localeCompare(currentId) <= 0))
      ) {
        return {
          outcome: 'unchanged' as const,
          lastDeliveredMessageId: currentId,
        };
      }
      const updated = await tx.conversationMember.update({
        where: { id: access.id },
        data: {
          lastDeliveredMessageId: message.id,
          lastDeliveredMessageCreatedAt: message.createdAt,
        },
        select: { lastDeliveredMessageId: true },
      });
      return {
        outcome: 'updated' as const,
        lastDeliveredMessageId: updated.lastDeliveredMessageId,
      };
    });
  }

  async unreadCount(userId: string, conversationId: string) {
    const access = await this.getAccess(userId, conversationId);
    if (!access) return null;
    return this.countUnread(userId, access);
  }

  async setReaction(userId: string, messageId: string, emoji: string) {
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId, ...visibleTo(userId) },
      select: {
        id: true,
        conversationId: true,
        deletedAt: true,
        createdAt: true,
        type: true,
      },
    });
    if (!msg) return { outcome: 'not_found' as const };
    const access = await this.getAccess(userId, msg.conversationId);
    if (!access) return { outcome: 'forbidden' as const };
    if (msg.type === 'system' || msg.createdAt < historyStart(access)) {
      return { outcome: 'not_found' as const };
    }
    if (msg.deletedAt) return { outcome: 'deleted' as const };
    await this.prisma.messageReaction.upsert({
      where: { messageId_userId: { messageId, userId } },
      create: { messageId, userId, emoji },
      update: { emoji },
    });
    const recipientUserIds = await this.messageRecipientUserIds(
      msg.conversationId,
      access.conversation.familyId,
    );
    return {
      outcome: 'ok' as const,
      conversationId: msg.conversationId,
      recipientUserIds,
    };
  }

  async removeReaction(userId: string, messageId: string) {
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId, ...visibleTo(userId) },
      select: { id: true, conversationId: true, createdAt: true, type: true },
    });
    if (!msg) return { outcome: 'not_found' as const };
    const access = await this.getAccess(userId, msg.conversationId);
    if (!access) return { outcome: 'forbidden' as const };
    if (msg.type === 'system' || msg.createdAt < historyStart(access))
      return { outcome: 'not_found' as const };
    await this.prisma.messageReaction.deleteMany({
      where: { messageId, userId },
    });
    const recipientUserIds = await this.messageRecipientUserIds(
      msg.conversationId,
      access.conversation.familyId,
    );
    return {
      outcome: 'ok' as const,
      conversationId: msg.conversationId,
      recipientUserIds,
    };
  }

  async unsendMessage(userId: string, messageId: string) {
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId, ...visibleTo(userId) },
      select: {
        id: true,
        conversationId: true,
        senderUserId: true,
        mediaUrl: true,
        deletedAt: true,
        createdAt: true,
        type: true,
      },
    });
    if (!msg) return { outcome: 'not_found' as const };
    const access = await this.getAccess(userId, msg.conversationId);
    if (!access) return { outcome: 'forbidden' as const };
    if (msg.type === 'system' || msg.createdAt < historyStart(access))
      return { outcome: 'not_found' as const };
    if (msg.senderUserId !== userId) return { outcome: 'not_sender' as const };
    if (msg.deletedAt) {
      return {
        outcome: 'already_deleted' as const,
        conversationId: msg.conversationId,
      };
    }
    // The text is erased, not only hidden, here and in the push record.
    // media_url must stay (DB check); the Storage object is removed below.
    await this.prisma.$transaction([
      this.prisma.message.update({
        where: { id: messageId },
        data: { deletedAt: new Date(), content: UNSENT_MESSAGE_PLACEHOLDER },
      }),
      this.prisma.notification.updateMany({
        where: {
          notification_type: 'message',
          related_table: NOTIFICATION_SOURCE_MESSAGE,
          related_id: messageId,
        },
        data: { message: UNSENT_MESSAGE_PLACEHOLDER },
      }),
    ]);
    const [recipientUserIds, otherLiveReferences] = await Promise.all([
      this.messageRecipientUserIds(
        msg.conversationId,
        access.conversation.familyId,
      ),
      msg.mediaUrl
        ? this.prisma.message.count({
            where: { mediaUrl: msg.mediaUrl, deletedAt: null },
          })
        : Promise.resolve(0),
    ]);
    return {
      outcome: 'deleted' as const,
      conversationId: msg.conversationId,
      // Keep the Storage object while another live message still points at it.
      mediaPath: otherLiveReferences === 0 ? msg.mediaUrl : null,
      recipientUserIds,
    };
  }

  private getAccess(
    userId: string,
    conversationId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    return tx.conversationMember.findFirst({
      where: {
        conversationId,
        userId,
        isActive: true,
        conversation: {
          family: {
            status: 'active',
            members: { some: { userId, status: 'accepted' } },
          },
        },
      },
      select: {
        id: true,
        joinedAt: true,
        historyClearedAt: true,
        isGroupAdmin: true,
        hiddenMessageVersion: true,
        pinnedAt: true,
        mutedUntil: true,
        lastReadMessageId: true,
        lastReadMessageCreatedAt: true,
        lastReadAt: true,
        lastDeliveredMessageId: true,
        lastDeliveredMessageCreatedAt: true,
        conversation: {
          select: {
            id: true,
            familyId: true,
            type: true,
            title: true,
            creator: { select: { id: true, fullName: true } },
            family: {
              select: {
                ownerUserId: true,
                members: {
                  where: {
                    userId,
                    status: 'accepted',
                    OR: [
                      { canManageCare: true, isHired: false },
                      { family: { ownerUserId: userId } },
                    ],
                  },
                  select: { id: true },
                  take: 1,
                },
              },
            },
            createdAt: true,
            updatedAt: true,
            messages: {
              where: visibleTo(userId),
              select: messageSelectFor(userId),
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
            },
          },
        },
      },
    });
  }

  async getManagedGroup(
    actorUserId: string,
    conversationId: string,
    tx: Prisma.TransactionClient | PrismaService,
  ) {
    const conversation = await tx.conversation.findFirst({
      where: {
        id: conversationId,
        type: 'group',
        family: {
          status: 'active',
          members: {
            some: {
              userId: actorUserId,
              status: 'accepted',
              OR: [
                { canManageCare: true, isHired: false },
                { family: { ownerUserId: actorUserId } },
              ],
            },
          },
        },
      },
      select: {
        id: true,
        familyId: true,
        family: { select: { ownerUserId: true } },
      },
    });
    return conversation;
  }

  private listCurrentMembers(conversationId: string, familyId: string) {
    return this.prisma.conversationMember.findMany({
      where: {
        conversationId,
        isActive: true,
        profile: {
          family_members_family_members_user_idToprofiles: {
            some: {
              familyId,
              status: 'accepted',
              family: { status: 'active' },
            },
          },
        },
      },
      select: {
        userId: true,
        isGroupAdmin: true,
        joinedAt: true,
        lastReadMessageId: true,
        lastDeliveredMessageId: true,
        profile: { select: { fullName: true, avatarUrl: true } },
      },
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
      take: 100,
    });
  }

  private countUnread(userId: string, access: any) {
    return this.prisma.message.count({
      where: {
        conversationId: access.conversation.id,
        senderUserId: { not: userId },
        ...visibleTo(userId),
        createdAt: { gte: historyStart(access) },
        // An unsent message no longer waits to be read.
        deletedAt: null,
        AND: [
          {
            OR: [{ type: { not: 'call' } }, { callLog: { status: 'missed' } }],
          },
          ...(access.lastReadMessageCreatedAt
            ? [
                {
                  OR: [
                    { createdAt: { gt: access.lastReadMessageCreatedAt } },
                    {
                      createdAt: access.lastReadMessageCreatedAt,
                      id: { gt: access.lastReadMessageId },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
    });
  }

  private async unreadCounts(userId: string, conversationIds: string[]) {
    if (conversationIds.length === 0) return new Map<string, number>();
    const rows = await this.prisma.$queryRaw<
      Array<{ conversationId: string; count: number }>
    >(Prisma.sql`
      SELECT cm.conversation_id AS "conversationId", count(m.id)::int AS count
      FROM conversation_members cm
      JOIN messages m ON m.conversation_id = cm.conversation_id
      LEFT JOIN call_logs cl ON cl.id = m.call_log_id
      WHERE cm.user_id = ${userId}::uuid
        AND cm.is_active = TRUE
        AND cm.conversation_id IN (${Prisma.join(
          conversationIds.map((id) => Prisma.sql`${id}::uuid`),
        )})
        AND m.sender_id <> ${userId}::uuid
        AND m.created_at >= cm.joined_at
        AND (cm.history_cleared_at IS NULL OR m.created_at >= cm.history_cleared_at)
        AND m.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.conversation_message_hides h
          WHERE h.user_id = cm.user_id AND h.message_id = m.id
        )
        AND (m.message_type <> 'call' OR cl.status = 'missed')
        AND (
          cm.last_read_message_id IS NULL
          OR (m.created_at, m.id) > (
            cm.last_read_message_created_at,
            cm.last_read_message_id
          )
        )
      GROUP BY cm.conversation_id
    `);
    return new Map(rows.map((row) => [row.conversationId, row.count]));
  }

  private async currentParticipants(conversationIds: string[]) {
    if (conversationIds.length === 0) {
      return new Map<
        string,
        Array<{
          userId: string;
          lastReadMessageId?: string | null;
          lastDeliveredMessageId?: string | null;
          profile: { fullName: string | null; avatarUrl: string | null };
        }>
      >();
    }
    const rows = await this.prisma.$queryRaw<
      Array<{
        conversationId: string;
        userId: string;
        lastReadMessageId: string | null;
        lastDeliveredMessageId: string | null;
        fullName: string | null;
        avatarUrl: string | null;
      }>
    >(Prisma.sql`
      SELECT cm.conversation_id AS "conversationId",
             cm.user_id AS "userId",
             cm.last_read_message_id AS "lastReadMessageId",
             cm.last_delivered_message_id AS "lastDeliveredMessageId",
             p.full_name AS "fullName",
             p.avatar_url AS "avatarUrl"
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      JOIN families f ON f.id = c.family_id AND f.status = 'active'
      JOIN family_members fm
        ON fm.family_id = c.family_id
       AND fm.user_id = cm.user_id
       AND fm.status = 'accepted'
      JOIN profiles p ON p.id = cm.user_id
      WHERE cm.is_active = TRUE
        AND cm.conversation_id IN (${Prisma.join(
          conversationIds.map((id) => Prisma.sql`${id}::uuid`),
        )})
      ORDER BY cm.conversation_id, cm.joined_at, cm.user_id
    `);
    const grouped = new Map<
      string,
      Array<{
        userId: string;
        lastReadMessageId?: string | null;
        lastDeliveredMessageId?: string | null;
        profile: { fullName: string | null; avatarUrl: string | null };
      }>
    >();
    for (const row of rows) {
      const values = grouped.get(row.conversationId) ?? [];
      values.push({
        userId: row.userId,
        lastReadMessageId: row.lastReadMessageId,
        lastDeliveredMessageId: row.lastDeliveredMessageId,
        profile: { fullName: row.fullName, avatarUrl: row.avatarUrl },
      });
      grouped.set(row.conversationId, values);
    }
    return grouped;
  }

  private async withRetry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= CHAT_TRANSACTION_RETRY_LIMIT; attempt++) {
      try {
        return await work();
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2002' || error.code === 'P2034');
        if (!retryable || attempt === CHAT_TRANSACTION_RETRY_LIMIT) throw error;
      }
    }
    throw new Error('Unreachable chat transaction retry state');
  }
}
