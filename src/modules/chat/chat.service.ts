import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../common/errors/app.error';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CHAT_ALLOWED_AUDIO_MIME,
  CHAT_ALLOWED_IMAGE_MIME,
  CHAT_MEDIA_BUCKET,
  CHAT_MEDIA_DOWNLOAD_TTL_SECONDS,
  MESSAGE_CREATED_EVENT,
  MESSAGE_DELETED_EVENT,
  MESSAGE_DELIVERED_EVENT,
  MESSAGE_REACTION_EVENT,
  MESSAGE_SEEN_EVENT,
} from './chat.constants';
import { ChatRepository } from './chat.repository';
import type {
  ChatListQueryDto,
  ChatSearchQueryDto,
  ConversationPreferenceDto,
  MessageHistoryQueryDto,
  CreateAttachmentDto,
  CreateGroupDto,
  SendMessageDto,
} from './dto/chat.dto';

const cursorSchema = z
  .tuple([
    z.iso.datetime({ offset: true }),
    z.string().uuid(),
    z.iso.datetime({ offset: true }).nullable().optional(),
  ])
  .transform(([createdAt, id, pinnedAt]) => ({
    createdAt: new Date(createdAt),
    id,
    pinnedAt: pinnedAt ? new Date(pinnedAt) : null,
  }));

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly repository: ChatRepository,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    @Optional() private readonly supabase?: SupabaseService,
  ) {}

  async createDirect(userId: string, familyId: string, targetMemberId: string) {
    const result = await this.repository.getOrCreateDirect(
      userId,
      familyId,
      targetMemberId,
    );
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'self') {
      throw new BusinessRuleError(
        ErrorCode.DIRECT_CONVERSATION_CONFLICT,
        'A direct conversation requires another accepted family member',
      );
    }
    return {
      conversation: await this.detail(userId, result.conversationId),
      created: result.outcome === 'created',
    };
  }

  async createGroup(userId: string, familyId: string, dto: CreateGroupDto) {
    const result = await this.repository.createGroup(userId, familyId, dto);
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'invalid_target') this.invalidMember();
    return this.detail(userId, result.conversationId);
  }

  async list(userId: string, query: ChatListQueryDto) {
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const rows = await this.repository.listVisible(userId, query, cursor);
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page.at(-1);
    const latestMessages = page
      .map((row) => row.conversation.messages?.[0])
      .filter(Boolean);
    const signedUrls = await this.signMediaUrls(latestMessages);
    return {
      data: page.map((row) => ({
        ...this.mapConversation(row.conversation, row.unreadCount, signedUrls),
        ...(row.historyClearedAt
          ? { historyClearedAt: row.historyClearedAt }
          : {}),
        ...(row.pinnedAt ? { pinnedAt: row.pinnedAt } : {}),
        ...(row.mutedUntil ? { mutedUntil: row.mutedUntil } : {}),
        ...(row.hiddenMessageVersion
          ? { hiddenMessageVersion: row.hiddenMessageVersion }
          : {}),
      })),
      pagination: {
        limit: query.limit,
        hasMore,
        nextCursor:
          hasMore && last
            ? this.encodeListCursor(
                last.conversation.updatedAt,
                last.conversation.id,
                last.pinnedAt ?? null,
              )
            : null,
      },
    };
  }

  async detail(userId: string, conversationId: string) {
    const result = await this.repository.detail(userId, conversationId);
    if (!result) this.notFound();
    const latest = result.access.conversation.messages?.[0];
    const signedUrls = latest ? await this.signMediaUrls([latest]) : undefined;
    return {
      ...this.mapConversation(
        { ...result.access.conversation, members: result.members },
        result.unreadCount,
        signedUrls,
      ),
      ...(result.access.pinnedAt ? { pinnedAt: result.access.pinnedAt } : {}),
      ...(result.access.historyClearedAt
        ? { historyClearedAt: result.access.historyClearedAt }
        : {}),
      ...(result.access.mutedUntil
        ? { mutedUntil: result.access.mutedUntil }
        : {}),
      ...(result.access.hiddenMessageVersion
        ? { hiddenMessageVersion: result.access.hiddenMessageVersion }
        : {}),
      ...(result.access.conversation.type === 'group'
        ? {
            canManageGroup: !!result.access.conversation.family?.members.length,
          }
        : {}),
    };
  }

  async members(userId: string, conversationId: string) {
    const members = await this.repository.listMembers(userId, conversationId);
    if (!members) this.notFound();
    return { data: members.map((member) => this.mapMember(member)) };
  }

  async renameGroup(userId: string, conversationId: string, title: string) {
    if (!(await this.repository.renameGroup(userId, conversationId, title)))
      this.notFound();
    await this.conversationChanged(conversationId);
    return this.detail(userId, conversationId);
  }

  async leaveGroup(userId: string, conversationId: string) {
    const message = await this.repository.leaveGroup(userId, conversationId);
    if (!message) this.notFound();
    await this.publishMembershipEvent(message);
    this.emit(userId, 'conversation.changed', { conversationId });
  }

  async clearHistory(userId: string, conversationId: string) {
    const result = await this.repository.clearHistory(userId, conversationId);
    if (!result) this.notFound();
    this.emit(userId, 'conversation.historyCleared', {
      conversationId,
      historyClearedAt: result.historyClearedAt,
    });
    return result;
  }

  async hideMessageForSelf(userId: string, messageId: string) {
    const result = await this.repository.hideMessageForSelf(userId, messageId);
    if (!result) {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    this.emit(userId, 'message.hiddenForSelf', result);
    return result;
  }

  async updatePreferences(
    userId: string,
    conversationId: string,
    dto: ConversationPreferenceDto,
  ) {
    const now = Date.now();
    const muteOptions = {
      off: null,
      hour: new Date(now + 3_600_000),
      eightHours: new Date(now + 8 * 3_600_000),
      day: new Date(now + 86_400_000),
      forever: new Date('9999-01-01T00:00:00Z'),
    };
    const ok = await this.repository.setPreferences(userId, conversationId, {
      ...(dto.pinned !== undefined
        ? { pinnedAt: dto.pinned ? new Date(now) : null }
        : {}),
      ...(dto.hidden !== undefined
        ? { hiddenAt: dto.hidden ? new Date(now) : null }
        : {}),
      ...(dto.mute !== undefined ? { mutedUntil: muteOptions[dto.mute] } : {}),
    });
    if (!ok) this.notFound();
    this.emit(userId, 'conversation.changed', { conversationId });
    return this.detail(userId, conversationId);
  }

  async pinnedMessages(userId: string, conversationId: string) {
    const rows = await this.repository.pinnedMessages(userId, conversationId);
    if (!rows) this.notFound();
    const urls = await this.signMediaUrls(rows);
    return { data: rows.map((row) => this.mapMessage(row, urls)) };
  }

  async pinMessage(
    userId: string,
    conversationId: string,
    messageId: string,
    pin: boolean,
  ) {
    const result = await this.repository.setMessagePin(
      userId,
      conversationId,
      messageId,
      pin,
    );
    if (result === 'forbidden') this.accessDenied();
    if (result === 'not_found')
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    if (result === 'limit')
      throw new ConflictError(
        'A conversation can pin at most 3 messages',
        ErrorCode.CHAT_PIN_LIMIT,
      );
    await this.conversationChanged(conversationId);
    return this.pinnedMessages(userId, conversationId);
  }

  async editText(userId: string, messageId: string, content: string) {
    const result = await this.repository.editText(userId, messageId, content);
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'not_found')
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    if (result.outcome === 'unsupported')
      throw new BusinessRuleError(
        ErrorCode.CHAT_ACTION_UNAVAILABLE,
        'Only text messages can be edited',
      );
    await this.messageChanged(result.message);
    return this.mapMessage(result.message);
  }

  async forwardMessage(
    userId: string,
    messageId: string,
    conversationId: string,
    clientMessageId: string,
  ) {
    const result = await this.repository.forwardMessage(
      userId,
      messageId,
      conversationId,
      clientMessageId,
      this.actionFingerprint(['forward', messageId, conversationId]),
    );
    return this.finishSpecialMessage(result);
  }

  async startLocationShare(
    userId: string,
    conversationId: string,
    clientMessageId: string,
  ) {
    const result = await this.repository.startLocationShare(
      userId,
      conversationId,
      clientMessageId,
      this.actionFingerprint(['location', conversationId]),
    );
    return this.finishSpecialMessage(result);
  }

  async currentLocationShare(userId: string, messageId: string) {
    const position = await this.repository.currentSharedLocation(
      userId,
      messageId,
    );
    if (!position)
      throw new NotFoundError(
        'Location share not found',
        ErrorCode.MESSAGE_NOT_FOUND,
      );
    return position;
  }

  async stopLocationShare(userId: string, messageId: string) {
    const result = await this.repository.stopLocationShare(userId, messageId);
    if (!result)
      throw new NotFoundError(
        'Location share not found',
        ErrorCode.MESSAGE_NOT_FOUND,
      );
    await this.messageChanged(result);
    return this.mapMessage(result);
  }

  async search(userId: string, query: ChatSearchQueryDto) {
    const rows = await this.repository.searchMessages(
      userId,
      query,
      query.cursor ? this.decodeCursor(query.cursor) : undefined,
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const hasMore = rows.length > page.length;
    const counted = Boolean(query.conversationId) && !query.cursor;
    return {
      data: page.map(({ total: _, ...hit }) => hit),
      pagination: {
        limit: query.limit,
        total: counted ? (rows[0]?.total ?? 0) : null,
        hasMore,
        nextCursor:
          hasMore && last ? this.encodeCursor(last.createdAt, last.id) : null,
      },
    };
  }

  private actionFingerprint(fields: string[]) {
    return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  }

  private async finishSpecialMessage(
    result: Awaited<ReturnType<ChatRepository['forwardMessage']>>,
  ) {
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'unavailable')
      throw new BusinessRuleError(
        ErrorCode.CHAT_ACTION_UNAVAILABLE,
        'The source message or location share is unavailable',
      );
    if (result.outcome === 'conflict')
      throw new ConflictError(
        'The client message ID was already used',
        ErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT,
      );
    const urls = await this.signMediaUrls([result.message]);
    const message = this.mapMessage(result.message, urls);
    if (result.outcome === 'created') {
      await this.publishMessage(result.recipientUserIds, message);
    }
    return { ...message, created: result.outcome === 'created' };
  }

  private emit(
    userId: string,
    event: string,
    payload: Record<string, unknown>,
  ) {
    try {
      this.realtime.emitToUser(userId, event, payload);
    } catch {
      this.logger.warn('Chat realtime delivery failed');
    }
  }

  private async conversationChanged(
    conversationId: string,
    formerMember?: string,
  ) {
    const users = new Set(
      await this.repository.resolveConversationRecipients(conversationId),
    );
    if (formerMember) users.add(formerMember);
    for (const user of users)
      this.emit(user, 'conversation.changed', { conversationId });
  }

  private async messageChanged(message: {
    id: string;
    conversationId: string;
    createdAt: Date;
    content: string;
    editedAt: Date | null;
    locationStoppedAt: Date | null;
  }) {
    const users = await this.repository.resolveConversationRecipients(
      message.conversationId,
      undefined,
      message.createdAt,
      message.id,
    );
    for (const user of users)
      this.emit(user, 'message.updated', {
        conversationId: message.conversationId,
        messageId: message.id,
        content: message.content,
        editedAt: message.editedAt,
        locationStoppedAt: message.locationStoppedAt,
      });
  }

  private async publishMembershipEvent(
    message: NonNullable<Awaited<ReturnType<ChatRepository['leaveGroup']>>>,
  ) {
    try {
      const users = await this.repository.resolveConversationRecipients(
        message.conversationId,
        undefined,
        message.createdAt,
      );
      const payload = this.mapMessage(message);
      for (const user of users) {
        this.emit(user, MESSAGE_CREATED_EVENT, payload);
        this.emit(user, 'conversation.changed', {
          conversationId: message.conversationId,
        });
      }
    } catch {
      this.logger.warn('Chat membership event delivery failed');
    }
  }

  private async publishMessage(
    users: string[],
    message: ReturnType<ChatService['mapMessage']>,
    replyCreatedAt?: Date,
  ) {
    const { replyTo, ...withoutReply } = message;
    const canSeeReply = new Set<string>();
    if (replyTo && replyCreatedAt) {
      try {
        const recipients = await this.repository.resolveConversationRecipients(
          message.conversationId,
          undefined,
          replyCreatedAt,
          replyTo.id,
        );
        for (const user of recipients) canSeeReply.add(user);
      } catch {
        this.logger.warn('Could not resolve chat reply visibility');
      }
    }
    for (const user of users) {
      this.emit(
        user,
        MESSAGE_CREATED_EVENT,
        canSeeReply.has(user) ? message : withoutReply,
      );
    }
    void this.deliverMessageNotification(message.id);
  }

  private async deliverMessageNotification(id: string) {
    try {
      await this.notifications.processMessage(id);
      await this.repository.completeMessageNotification(id);
    } catch {
      this.logger.warn('Message notification pending retry');
    }
  }

  private notificationTimer?: NodeJS.Timeout;
  private repairing = false;

  onApplicationBootstrap() {
    this.notificationTimer = setInterval(
      () => void this.repairNotifications(),
      30000,
    );
    this.notificationTimer.unref();
  }

  onApplicationShutdown() {
    if (this.notificationTimer) clearInterval(this.notificationTimer);
  }

  async repairNotifications() {
    if (this.repairing) return;
    this.repairing = true;
    try {
      const jobs = await this.repository.claimDueMessageNotifications();
      for (const job of jobs) await this.deliverMessageNotification(job.id);
    } catch {
      this.logger.warn('Message notification retry sweep failed');
    } finally {
      this.repairing = false;
    }
  }

  async addMember(userId: string, conversationId: string, memberId: string) {
    const result = await this.repository.addGroupMember(
      userId,
      conversationId,
      memberId,
    );
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'invalid_target') this.invalidMember();
    if (result.outcome === 'exists') {
      throw new ConflictError(
        'Conversation member already exists',
        ErrorCode.CONVERSATION_MEMBER_ALREADY_EXISTS,
      );
    }
    await this.publishMembershipEvent(result.message);
    return this.members(userId, conversationId);
  }

  async removeMember(userId: string, conversationId: string, memberId: string) {
    const result = await this.repository.removeGroupMember(
      userId,
      conversationId,
      memberId,
    );
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'invalid_target') this.invalidMember();
    if (result.outcome === 'not_found') {
      throw new NotFoundError(
        'Conversation member not found',
        ErrorCode.CONVERSATION_MEMBER_NOT_FOUND,
      );
    }
    await this.conversationChanged(conversationId, result.removedUserId);
  }

  async createAttachment(
    userId: string,
    conversationId: string,
    dto: CreateAttachmentDto,
  ) {
    const allowed = await this.repository.hasAccess(userId, conversationId);
    if (!allowed) this.accessDenied();
    const mimeTable =
      dto.kind === 'image' ? CHAT_ALLOWED_IMAGE_MIME : CHAT_ALLOWED_AUDIO_MIME;
    const ext = mimeTable[dto.contentType.toLowerCase()];
    if (!ext) {
      throw new BusinessRuleError(
        ErrorCode.INVALID_FILE_TYPE,
        'Unsupported attachment content type',
      );
    }
    const mediaPath = `${this.ownMediaPrefix(conversationId, userId)}${randomUUID()}.${ext}`;
    if (!this.supabase) {
      throw new ServiceUnavailableError('Chat media storage is not configured');
    }
    const { data, error } = await this.supabase
      .getAdminAuthClient()
      .storage.from(CHAT_MEDIA_BUCKET)
      .createSignedUploadUrl(mediaPath);
    if (error || !data?.signedUrl) {
      this.logger.warn('Failed to create signed upload URL for chat media');
      throw new ServiceUnavailableError('Unable to create upload URL');
    }
    return {
      mediaPath,
      uploadUrl: data.signedUrl,
      token: data.token,
    };
  }

  async send(userId: string, conversationId: string, dto: SendMessageDto) {
    const type = dto.type ?? 'text';
    if (
      type !== 'text' &&
      !this.isOwnMediaPath(dto.mediaPath, type, conversationId, userId)
    ) {
      throw new ValidationError(
        [
          {
            path: ['mediaPath'],
            message:
              'mediaPath must be an attachment this user uploaded to this conversation',
          },
        ],
        'Invalid mediaPath',
      );
    }
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          conversationId,
          type,
          content: dto.content ?? null,
          mediaPath: dto.mediaPath ?? null,
          durationMs: dto.durationMs ?? null,
          replyToMessageId: dto.replyToMessageId ?? null,
        }),
      )
      .digest('hex');
    const result = await this.repository.sendMessage(
      userId,
      conversationId,
      dto,
      fingerprint,
    );
    if (result.outcome === 'forbidden') this.accessDenied();
    if (result.outcome === 'invalid_reply') {
      throw new NotFoundError(
        'Replied message not found in this conversation',
        ErrorCode.MESSAGE_NOT_FOUND,
      );
    }
    if (result.outcome === 'conflict') {
      throw new ConflictError(
        'The client message ID was already used with different content',
        ErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT,
      );
    }
    const signedUrls = await this.signMediaUrls([result.message]);
    const message = this.mapMessage(result.message, signedUrls);
    if (result.outcome === 'created') {
      await this.publishMessage(
        result.recipientUserIds,
        message,
        result.message.replyTo?.createdAt,
      );
    }
    return { ...message, created: result.outcome === 'created' };
  }

  async history(
    userId: string,
    conversationId: string,
    query: MessageHistoryQueryDto,
  ) {
    if (query.after) {
      return this.historyAfter(
        userId,
        conversationId,
        query.after,
        query.limit,
      );
    }
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const result = await this.repository.history(
      userId,
      conversationId,
      query,
      cursor,
    );
    if (result.outcome === 'forbidden') this.notFound();
    if (result.outcome === 'anchor_not_found') {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    const hasMore = result.messages.length > query.limit;
    const page = hasMore
      ? result.messages.slice(0, query.limit)
      : result.messages;
    const last = page.at(-1);
    const signedUrls = await this.signMediaUrls(page);
    return {
      data: page.map((message) => this.mapMessage(message, signedUrls)),
      pagination: {
        limit: query.limit,
        ...(result.total === undefined ? {} : { total: result.total }),
        hasMore,
        ...(result.hiddenMessageVersion
          ? { hiddenMessageVersion: result.hiddenMessageVersion }
          : {}),
        nextCursor:
          hasMore && last ? this.encodeCursor(last.createdAt, last.id) : null,
      },
    };
  }

  /**
   * Same page shape as [history] (newest first). `hasMore` means even newer
   * messages exist: the client should reload the latest page instead.
   */
  private async historyAfter(
    userId: string,
    conversationId: string,
    afterId: string,
    limit: number,
  ) {
    const result = await this.repository.historyAfter(
      userId,
      conversationId,
      afterId,
      limit,
    );
    if (result.outcome === 'forbidden') this.notFound();
    if (result.outcome === 'anchor_not_found') {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    const hasMore = result.messages.length > limit;
    const page = (
      hasMore ? result.messages.slice(0, limit) : result.messages
    ).reverse();
    const signedUrls = await this.signMediaUrls(page);
    return {
      data: page.map((message) => this.mapMessage(message, signedUrls)),
      pagination: {
        limit,
        hasMore,
        nextCursor: null,
        ...(result.hiddenMessageVersion
          ? { hiddenMessageVersion: result.hiddenMessageVersion }
          : {}),
      },
    };
  }

  async markRead(userId: string, conversationId: string, messageId: string) {
    const result = await this.repository.markRead(
      userId,
      conversationId,
      messageId,
    );
    if (result.outcome === 'forbidden') this.notFound();
    if (result.outcome === 'not_found') {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    const access = result.access;
    if (result.outcome === 'updated') {
      const recipientUserIds =
        await this.repository.resolveConversationRecipients(
          conversationId,
          userId,
        );
      for (const recipientUserId of recipientUserIds) {
        try {
          this.realtime.emitToUser(recipientUserId, MESSAGE_SEEN_EVENT, {
            conversationId,
            userId,
            lastReadMessageId: access.lastReadMessageId,
          });
        } catch {
          this.logger.warn('Realtime message.seen delivery failed');
        }
      }
    }
    return {
      conversationId,
      lastReadMessageId: access.lastReadMessageId,
      lastReadAt: access.lastReadAt,
      updated: result.outcome === 'updated',
    };
  }

  async markDelivered(
    userId: string,
    conversationId: string,
    messageId: string,
  ) {
    const result = await this.repository.markDelivered(
      userId,
      conversationId,
      messageId,
    );
    if (result.outcome === 'forbidden' || result.outcome === 'not_found') {
      return result;
    }
    if (result.outcome === 'updated') {
      const recipientUserIds =
        await this.repository.resolveConversationRecipients(
          conversationId,
          userId,
        );
      for (const recipientUserId of recipientUserIds) {
        try {
          this.realtime.emitToUser(recipientUserId, MESSAGE_DELIVERED_EVENT, {
            conversationId,
            userId,
            messageId: result.lastDeliveredMessageId,
          });
        } catch {
          this.logger.warn('Realtime message.delivered delivery failed');
        }
      }
    }
    return {
      outcome: result.outcome,
      messageId: result.lastDeliveredMessageId,
    };
  }

  async unreadCount(userId: string, conversationId: string) {
    const count = await this.repository.unreadCount(userId, conversationId);
    if (count === null) this.notFound();
    return { count };
  }

  async setReaction(userId: string, messageId: string, emoji: string) {
    const result = await this.repository.setReaction(userId, messageId, emoji);
    if (result.outcome === 'not_found' || result.outcome === 'forbidden') {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    if (result.outcome === 'deleted') {
      throw new BusinessRuleError(
        ErrorCode.MESSAGE_INVALID_CONTENT,
        'Cannot react to a deleted message',
      );
    }
    for (const recipientUserId of result.recipientUserIds) {
      try {
        this.realtime.emitToUser(recipientUserId, MESSAGE_REACTION_EVENT, {
          messageId,
          conversationId: result.conversationId,
          userId,
          emoji,
        });
      } catch {
        this.logger.warn('Realtime message.reaction delivery failed');
      }
    }
    return { messageId, conversationId: result.conversationId, userId, emoji };
  }

  async removeReaction(userId: string, messageId: string) {
    const result = await this.repository.removeReaction(userId, messageId);
    if (result.outcome === 'not_found' || result.outcome === 'forbidden') {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    for (const recipientUserId of result.recipientUserIds) {
      try {
        this.realtime.emitToUser(recipientUserId, MESSAGE_REACTION_EVENT, {
          messageId,
          conversationId: result.conversationId,
          userId,
          emoji: null,
        });
      } catch {
        this.logger.warn('Realtime message.reaction removal failed');
      }
    }
  }

  async unsendMessage(userId: string, messageId: string) {
    const result = await this.repository.unsendMessage(userId, messageId);
    if (result.outcome === 'not_found' || result.outcome === 'forbidden') {
      throw new NotFoundError('Message not found', ErrorCode.MESSAGE_NOT_FOUND);
    }
    if (result.outcome === 'not_sender') {
      throw new ForbiddenError(
        'Chỉ người gửi mới có thể thu hồi tin nhắn',
        ErrorCode.MESSAGE_ACCESS_DENIED,
      );
    }
    if (result.outcome === 'deleted') {
      // Only the uploader's own, no-longer-referenced object is removed; legacy
      // paths without a user segment are never deleted from here.
      if (
        result.mediaPath &&
        this.supabase &&
        result.mediaPath.startsWith(
          this.ownMediaPrefix(result.conversationId, userId),
        )
      ) {
        void this.supabase
          .getAdminAuthClient()
          .storage.from(CHAT_MEDIA_BUCKET)
          .remove([result.mediaPath])
          .catch(() =>
            this.logger.warn('Failed to remove unsent chat media object'),
          );
      }
      for (const recipientUserId of result.recipientUserIds) {
        try {
          this.realtime.emitToUser(recipientUserId, MESSAGE_DELETED_EVENT, {
            messageId,
            conversationId: result.conversationId,
          });
        } catch {
          this.logger.warn('Realtime message.deleted delivery failed');
        }
      }
    }
    return { messageId, conversationId: result.conversationId, deleted: true };
  }

  /** Attachments live under `{conversationId}/{uploaderUserId}/`. */
  private ownMediaPrefix(conversationId: string, userId: string) {
    return `${conversationId}/${userId}/`;
  }

  /**
   * A media message may only reference a single-segment object under the
   * sender's own prefix, with an extension matching the message type, so a
   * member cannot re-send (and later unsend/delete) someone else's upload.
   */
  private isOwnMediaPath(
    mediaPath: string | undefined,
    type: 'image' | 'audio',
    conversationId: string,
    userId: string,
  ) {
    const prefix = this.ownMediaPrefix(conversationId, userId);
    if (!mediaPath?.startsWith(prefix)) return false;
    const fileName = mediaPath.slice(prefix.length);
    if (!fileName || fileName.includes('/') || fileName.includes('..')) {
      return false;
    }
    const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
    const allowed = Object.values(
      type === 'image' ? CHAT_ALLOWED_IMAGE_MIME : CHAT_ALLOWED_AUDIO_MIME,
    );
    return allowed.includes(ext);
  }

  private async signMediaUrls(
    rows: Array<{
      type?: string | null;
      mediaUrl?: string | null;
      deletedAt?: Date | null;
    }>,
  ): Promise<Map<string, string>> {
    const urls = new Map<string, string>();
    if (!this.supabase) return urls;
    const paths = [
      ...new Set(
        rows
          .filter(
            (r) =>
              !r.deletedAt &&
              (r.type === 'image' || r.type === 'audio') &&
              typeof r.mediaUrl === 'string' &&
              r.mediaUrl.length > 0,
          )
          .map((r) => r.mediaUrl as string),
      ),
    ];
    if (paths.length === 0) return urls;
    try {
      const { data, error } = await this.supabase
        .getAdminAuthClient()
        .storage.from(CHAT_MEDIA_BUCKET)
        .createSignedUrls(paths, CHAT_MEDIA_DOWNLOAD_TTL_SECONDS);
      if (error || !data) return urls;
      for (const item of data) {
        if (item.path && item.signedUrl) {
          urls.set(item.path, item.signedUrl);
        }
      }
    } catch {
      this.logger.warn('Failed to sign chat media download URLs');
    }
    return urls;
  }

  private mapConversation(
    row: any,
    unreadCount: number,
    signedUrls?: Map<string, string>,
  ) {
    return {
      id: row.id,
      familyId: row.familyId,
      type: row.type,
      title: row.title,
      ...(row.creator ? { creator: row.creator } : {}),
      participants: (row.members ?? []).map((member: any) =>
        this.mapMember(member),
      ),
      latestMessage: row.messages?.[0]
        ? this.mapMessage(row.messages[0], signedUrls)
        : null,
      unreadCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapMember(member: any) {
    return {
      userId: member.userId,
      fullName: member.profile.fullName,
      avatarUrl: member.profile.avatarUrl,
      ...(member.isGroupAdmin ? { isGroupAdmin: true } : {}),
      joinedAt: member.joinedAt ?? null,
      lastReadMessageId: member.lastReadMessageId ?? null,
      lastDeliveredMessageId: member.lastDeliveredMessageId ?? null,
    };
  }

  private mapMessage(row: any, signedUrls?: Map<string, string>) {
    const isDeleted = Boolean(row.deletedAt);
    const isMedia =
      !isDeleted &&
      (row.type === 'image' || row.type === 'audio') &&
      typeof row.mediaUrl === 'string' &&
      row.mediaUrl.length > 0;
    return {
      id: row.id,
      conversationId: row.conversationId,
      ...(row.clientMessageId ? { clientMessageId: row.clientMessageId } : {}),
      type: row.type ?? 'text',
      content: isDeleted
        ? ''
        : row.type === 'system'
          ? row.content === 'member_left'
            ? `${row.sender.fullName} đã rời nhóm.`
            : `${row.sender.fullName} đã được thêm vào nhóm.`
          : row.content,
      ...(row.type === 'system' ? { groupEvent: row.content } : {}),
      isDeleted,
      deletedAt: row.deletedAt ?? null,
      ...(row.editedAt ? { editedAt: row.editedAt } : {}),
      ...(row.isForwarded ? { isForwarded: true } : {}),
      ...(!isDeleted && row.type === 'location'
        ? {
            locationShare: {
              expiresAt: row.locationExpiresAt,
              stoppedAt: row.locationStoppedAt ?? null,
            },
          }
        : {}),
      sender: {
        id: row.sender.id,
        fullName: row.sender.fullName,
        avatarUrl: row.sender.avatarUrl,
      },
      createdAt: row.createdAt,
      ...(row.replyTo
        ? {
            replyTo: {
              id: row.replyTo.id,
              type: row.replyTo.type ?? 'text',
              content: row.replyTo.deletedAt ? '' : row.replyTo.content,
              isDeleted: Boolean(row.replyTo.deletedAt),
              senderId: row.replyTo.sender?.id ?? null,
              senderName: row.replyTo.sender?.fullName ?? null,
            },
          }
        : {}),
      reactions: (row.reactions ?? []).map((r: any) => ({
        userId: r.userId,
        emoji: r.emoji,
      })),
      ...(isMedia
        ? {
            media: {
              url: signedUrls?.get(row.mediaUrl) ?? null,
              path: row.mediaUrl,
              durationMs: row.mediaDurationMs ?? null,
            },
          }
        : {}),
      ...(!isDeleted && row.type === 'call' && row.callLog
        ? {
            call: {
              callId: row.callLog.id,
              callType: row.callLog.callType,
              status: row.callLog.status,
              durationSeconds: row.callLog.durationSeconds ?? null,
            },
          }
        : {}),
    };
  }

  private encodeCursor(date: Date, id: string) {
    return Buffer.from(`${date.toISOString()}|${id}`, 'utf8').toString(
      'base64url',
    );
  }

  private encodeListCursor(date: Date, id: string, pinnedAt: Date | null) {
    if (!pinnedAt) return this.encodeCursor(date, id);
    return Buffer.from(
      [date.toISOString(), id, pinnedAt.toISOString()].join('|'),
    ).toString('base64url');
  }

  private decodeCursor(value: string) {
    try {
      const parsed = cursorSchema.safeParse(
        Buffer.from(value, 'base64url')
          .toString('utf8')
          .split('|')
          .map((part, index) => (index === 2 && part === '' ? null : part)),
      );
      if (!parsed.success) throw new Error('invalid cursor');
      return parsed.data;
    } catch {
      throw new ValidationError(
        [{ path: ['cursor'], message: 'Invalid chat cursor' }],
        'Invalid cursor',
      );
    }
  }

  private notFound(): never {
    throw new NotFoundError(
      'Conversation not found',
      ErrorCode.CONVERSATION_NOT_FOUND,
    );
  }

  private accessDenied(): never {
    throw new NotFoundError(
      'Conversation not found',
      ErrorCode.CONVERSATION_NOT_FOUND,
    );
  }

  private invalidMember(): never {
    throw new BusinessRuleError(
      ErrorCode.CONVERSATION_INVALID_STATE,
      'Conversation members must be current accepted members of the active family',
    );
  }
}
