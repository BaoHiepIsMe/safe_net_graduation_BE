import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../database/prisma.service';
import { SupabaseService } from '../supabase/supabase.service';
import { RealtimeRoomAuthorizationService } from './realtime-room-authorization.service';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  CALL_SIGNAL_EVENT,
  CALL_SIGNAL_MAX_PER_WINDOW,
  CALL_SIGNAL_WINDOW_MS,
} from '../../modules/calls/calls.constants';
import { callSignalSchema } from '../../modules/calls/dto/call.dto';
import { CallSignalingService } from '../../modules/calls/call-signaling.service';
import {
  MESSAGE_DELIVERED_EVENT,
  MESSAGE_TYPING_EVENT,
  MESSAGE_TYPING_MAX_PER_WINDOW,
  MESSAGE_TYPING_WINDOW_MS,
} from '../../modules/chat/chat.constants';
import {
  messageDeliveredSchema,
  messageTypingSchema,
} from '../../modules/chat/dto/chat.dto';
import { ChatRepository } from '../../modules/chat/chat.repository';
import {
  LOCATION_WATCH_START_EVENT,
  LOCATION_WATCH_STOP_EVENT,
  LocationWatchService,
  locationWatchPayloadSchema,
} from '../../modules/locations/location-watch.service';

export const PRESENCE_CHANGED_EVENT = 'presence.changed';
export const PRESENCE_OFFLINE_GRACE_MS = 30_000;

/** Sent to `user:{id}` when that user is no longer in a family. */
export const FAMILY_MEMBERSHIP_REVOKED_EVENT = 'family.membership_revoked';

@WebSocketGateway()
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);
  private authenticatedUsers = new Map<string, string>(); // socket.id -> userId
  private userConnectionCounts = new Map<string, number>(); // userId -> active socket count
  private offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private signalWindows = new Map<
    string,
    { startedAt: number; count: number }
  >();
  private typingWindows = new Map<
    string,
    { startedAt: number; count: number }
  >();

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly roomAuthorization: RealtimeRoomAuthorizationService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  private readonly authenticating = new Map<string, Promise<void>>();
  private auditTimer?: ReturnType<typeof setInterval>;
  private auditing = false;

  afterInit() {
    this.auditTimer = setInterval(() => void this.checkSessions(), 60000);
    this.auditTimer.unref();
  }

  private async checkSessions() {
    if (this.auditing || !this.authenticatedUsers.size) return;
    this.auditing = true;
    try {
      const ids = [...new Set(this.authenticatedUsers.values())];
      const active = await this.supabaseService.activeUserIds(ids);
      for (const id of ids)
        if (!active.has(id))
          this.server.in(`user:${id}`).disconnectSockets(true);
    } catch {
      this.logger.warn('Could not recheck realtime sessions');
    } finally {
      this.auditing = false;
    }
  }

  onModuleDestroy() {
    clearInterval(this.auditTimer);
    for (const timer of this.offlineTimers.values()) {
      clearTimeout(timer);
    }
    this.offlineTimers.clear();
  }

  isUserOnline(userId: string): boolean {
    return (
      (this.userConnectionCounts.get(userId) ?? 0) > 0 ||
      this.offlineTimers.has(userId)
    );
  }

  async handleConnection(client: Socket) {
    const auth = this.authenticate(client);
    this.authenticating.set(client.id, auth);
    try {
      await auth;
    } finally {
      this.authenticating.delete(client.id);
    }
  }

  private async authenticate(client: Socket) {
    try {
      const authHeader =
        client.handshake.auth?.token || client.handshake.headers?.authorization;
      if (!authHeader) {
        this.logger.warn(
          `Unauthenticated WS connection attempted: ${client.id}`,
        );
        client.disconnect();
        return;
      }

      const token = authHeader.startsWith('Bearer ')
        ? authHeader.split(' ')[1]
        : authHeader;

      const user = await this.supabaseService.verifyToken(token);
      if (!user) {
        this.logger.warn(`Invalid token for WS client: ${client.id}`);
        client.disconnect();
        return;
      }

      // The socket may have dropped while the token was being verified; its
      // handleDisconnect already ran, so registering it now would leak the
      // socket and keep the user "online" forever.
      if (client.disconnected) {
        return;
      }

      this.authenticatedUsers.set(client.id, user.id);
      // Automatically join user's private room
      void client.join(`user:${user.id}`);
      if (user.sessionId) void client.join(`session:${user.sessionId}`);
      const prevCount = this.userConnectionCounts.get(user.id) ?? 0;
      this.userConnectionCounts.set(user.id, prevCount + 1);
      const pendingOffline = this.offlineTimers.get(user.id);
      if (pendingOffline) {
        clearTimeout(pendingOffline);
        this.offlineTimers.delete(user.id);
      } else if (prevCount === 0) {
        void this.broadcastPresence(user.id, true, null);
      }
      this.logger.log(
        `WS Client authenticated: ${client.id} (user: ${user.id})`,
      );
    } catch {
      this.logger.error('WS connection failed during authentication');
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    const userId = this.authenticatedUsers.get(client.id);
    this.authenticatedUsers.delete(client.id);
    this.signalWindows.delete(client.id);
    this.typingWindows.delete(client.id);
    const watchService = this.moduleRef?.get(LocationWatchService, {
      strict: false,
    });
    watchService?.handleDisconnect(client.id, (targetUserId, event, data) => {
      this.emitToUser(targetUserId, event, data);
    });
    if (userId) {
      const nextCount = (this.userConnectionCounts.get(userId) ?? 1) - 1;
      if (nextCount > 0) {
        this.userConnectionCounts.set(userId, nextCount);
      } else {
        this.userConnectionCounts.delete(userId);
        const disconnectedAt = new Date();
        const existing = this.offlineTimers.get(userId);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
          this.offlineTimers.delete(userId);
          if ((this.userConnectionCounts.get(userId) ?? 0) > 0) return;
          void this.handleOfflineGraceExpired(userId, disconnectedAt);
        }, PRESENCE_OFFLINE_GRACE_MS);
        timer.unref?.();
        this.offlineTimers.set(userId, timer);
      }
    }
    this.logger.log(`WS Client disconnected: ${client.id}`);
  }

  private async handleOfflineGraceExpired(
    userId: string,
    disconnectedAt: Date,
  ) {
    try {
      const prisma = this.moduleRef?.get(PrismaService, { strict: false });
      if (prisma) {
        await prisma.profile.update({
          where: { id: userId },
          data: { lastSeenAt: disconnectedAt },
        });
      }
    } catch {
      this.logger.warn('Failed to persist profile lastSeenAt');
    }
    await this.broadcastPresence(userId, false, disconnectedAt.toISOString());
  }

  private async broadcastPresence(
    userId: string,
    online: boolean,
    lastSeenAt: string | null,
  ) {
    try {
      const prisma = this.moduleRef?.get(PrismaService, { strict: false });
      if (!prisma) return;
      const myFamilies = await prisma.familyMember.findMany({
        where: { userId, status: 'accepted', family: { status: 'active' } },
        select: { familyId: true },
      });
      if (myFamilies.length === 0) return;
      const peers = await prisma.familyMember.findMany({
        where: {
          familyId: { in: myFamilies.map((f) => f.familyId) },
          status: 'accepted',
          userId: { not: userId },
        },
        distinct: ['userId'],
        select: { userId: true },
      });
      for (const peer of peers) {
        this.emitToUser(peer.userId, PRESENCE_CHANGED_EVENT, {
          userId,
          online,
          lastSeenAt,
        });
      }
    } catch {
      this.logger.warn('Failed to broadcast presence change');
    }
  }

  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { room: string },
  ) {
    await this.authenticating.get(client.id);
    const userId = this.authenticatedUsers.get(client.id);
    if (!userId) {
      return this.roomDenied();
    }

    if (!payload?.room) {
      return this.roomDenied();
    }

    const authorizedRoom = await this.roomAuthorization.authorize(
      userId,
      payload.room,
    );
    if (!authorizedRoom) return this.roomDenied();

    await client.join(authorizedRoom.name);
    this.logger.log(
      `Socket ${client.id} joined authorized ${authorizedRoom.type} room`,
    );
    return { success: true, data: { room: authorizedRoom.name } };
  }

  @SubscribeMessage('leave_room')
  handleLeaveRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { room: string },
  ) {
    if (
      typeof payload?.room !== 'string' ||
      payload.room.startsWith('user:') ||
      payload.room.startsWith('session:')
    )
      return { success: false };
    if (payload?.room) {
      void client.leave(payload.room);
    }
    return { success: true };
  }

  @SubscribeMessage(CALL_SIGNAL_EVENT)
  async handleCallSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ) {
    await this.authenticating.get(client.id);
    const userId = this.authenticatedUsers.get(client.id);
    if (!userId || !this.consumeSignalCapacity(client.id)) {
      return this.callSignalDenied();
    }
    const parsed = callSignalSchema.safeParse(payload);
    if (!parsed.success) return this.callSignalInvalid();
    const signaling = this.moduleRef?.get(CallSignalingService, {
      strict: false,
    });
    if (!signaling) return this.callSignalDenied();
    const authorization = await signaling.authorize(
      userId,
      parsed.data.callId,
      parsed.data.signalType,
    );
    if (!authorization) return this.callSignalDenied();
    this.emitToUser(authorization.targetUserId, CALL_SIGNAL_EVENT, {
      callId: parsed.data.callId,
      signalType: parsed.data.signalType,
      payload: parsed.data.payload,
      fromUserId: userId,
    });
    return {
      success: true,
      data: {
        callId: parsed.data.callId,
        signalType: parsed.data.signalType,
      },
    };
  }

  @SubscribeMessage(MESSAGE_TYPING_EVENT)
  async handleMessageTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ) {
    await this.authenticating.get(client.id);
    const userId = this.authenticatedUsers.get(client.id);
    if (!userId) {
      return this.messageTypingDenied();
    }
    const parsed = messageTypingSchema.safeParse(payload);
    if (!parsed.success) return this.messageTypingInvalid();

    // Bound the window by socket even for invalid or rotating conversation ids.
    const rateLimitKey = client.id;
    if (!this.consumeTypingCapacity(rateLimitKey)) {
      return this.messageTypingDenied();
    }

    const hasMembership =
      await this.roomAuthorization.hasConversationMembership(
        userId,
        parsed.data.conversationId,
      );
    if (!hasMembership) return this.messageTypingDenied();

    const chatRepo = this.moduleRef?.get(ChatRepository, { strict: false });
    if (chatRepo) {
      const recipientUserIds = await chatRepo.resolveConversationRecipients(
        parsed.data.conversationId,
        userId,
      );
      for (const recipientUserId of recipientUserIds) {
        this.emitToUser(recipientUserId, MESSAGE_TYPING_EVENT, {
          conversationId: parsed.data.conversationId,
          userId,
        });
      }
    }

    return {
      success: true,
      data: {
        conversationId: parsed.data.conversationId,
      },
    };
  }

  @SubscribeMessage(MESSAGE_DELIVERED_EVENT)
  async handleMessageDelivered(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ) {
    await this.authenticating.get(client.id);
    const userId = this.authenticatedUsers.get(client.id);
    if (!userId) {
      return this.messageDeliveredDenied();
    }
    const parsed = messageDeliveredSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        success: false,
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: 'Invalid message delivered payload',
          details: null,
        },
      };
    }
    const chatRepo = this.moduleRef?.get(ChatRepository, { strict: false });
    if (!chatRepo) return this.messageDeliveredDenied();
    const result = await chatRepo.markDelivered(
      userId,
      parsed.data.conversationId,
      parsed.data.messageId,
    );
    if (result.outcome === 'forbidden' || result.outcome === 'not_found') {
      return this.messageDeliveredDenied();
    }
    if (result.outcome === 'updated') {
      const recipientUserIds = await chatRepo.resolveConversationRecipients(
        parsed.data.conversationId,
        userId,
      );
      for (const recipientUserId of recipientUserIds) {
        this.emitToUser(recipientUserId, MESSAGE_DELIVERED_EVENT, {
          conversationId: parsed.data.conversationId,
          userId,
          messageId: result.lastDeliveredMessageId,
        });
      }
    }
    return {
      success: true,
      data: {
        conversationId: parsed.data.conversationId,
        messageId: result.lastDeliveredMessageId,
        updated: result.outcome === 'updated',
      },
    };
  }

  @SubscribeMessage(LOCATION_WATCH_START_EVENT)
  async handleLocationWatchStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ) {
    await this.authenticating.get(client.id);
    const userId = this.authenticatedUsers.get(client.id);
    if (!userId) return this.roomDenied();
    const parsed = locationWatchPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        success: false,
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: 'Invalid location watch payload',
          details: null,
        },
      };
    }
    const watchService = this.moduleRef?.get(LocationWatchService, {
      strict: false,
    });
    if (!watchService) return this.roomDenied();
    const result = await watchService.startWatch(
      client.id,
      userId,
      parsed.data.familyId,
      {
        emitToUser: (targetUserId, event, data) =>
          this.emitToUser(targetUserId, event, data),
        isUserOnline: (targetUserId) => this.isUserOnline(targetUserId),
      },
    );
    if (!result.allowed) return this.roomDenied();
    return {
      success: true,
      data: {
        familyId: parsed.data.familyId,
        targetCount: result.targetCount,
        expiresAt: result.expiresAt,
      },
    };
  }

  @SubscribeMessage(LOCATION_WATCH_STOP_EVENT)
  handleLocationWatchStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ) {
    const userId = this.authenticatedUsers.get(client.id);
    if (!userId) return { success: true };
    const parsed = locationWatchPayloadSchema.safeParse(payload);
    if (!parsed.success) return { success: false };
    const watchService = this.moduleRef?.get(LocationWatchService, {
      strict: false,
    });
    watchService?.stopWatch(
      client.id,
      parsed.data.familyId,
      (targetUserId, event, data) => this.emitToUser(targetUserId, event, data),
    );
    return { success: true };
  }

  /**
   * After [userId] left or was removed from [familyId] (committed): their
   * sockets leave `family:{familyId}` and every `member:`/`chat:` room the
   * fresh DB check no longer allows, then the user is told.
   */
  async revokeFamilyRooms(userId: string, familyId: string): Promise<void> {
    if (!this.server) return;
    const familyRoom = `family:${familyId}`;
    const sockets = await this.server.in(`user:${userId}`).fetchSockets();
    const checked = new Map<string, boolean>();
    for (const socket of sockets) {
      for (const room of socket.rooms) {
        if (room === familyRoom) {
          socket.leave(room);
          continue;
        }
        if (!room.startsWith('member:') && !room.startsWith('chat:')) {
          continue;
        }
        let allowed = checked.get(room);
        if (allowed === undefined) {
          allowed = Boolean(
            await this.roomAuthorization.authorize(userId, room),
          );
          checked.set(room, allowed);
        }
        if (!allowed) socket.leave(room);
      }
    }
    this.emitToUser(userId, FAMILY_MEMBERSHIP_REVOKED_EVENT, { familyId });
  }

  emitToSession(sessionId: string, event: string, data: unknown) {
    this.server?.to(`session:${sessionId}`).emit(event, data);
  }

  /** Drops the sockets of sessions that were just signed out. */
  disconnectSessions(sessionIds: string[]) {
    if (!this.server || !sessionIds.length) return;
    this.server
      .in(sessionIds.map((id) => `session:${id}`))
      .disconnectSockets(true);
  }

  // Broadcasters for domain services
  emitToUser(userId: string, event: string, data: any) {
    if (this.server) {
      this.server.to(`user:${userId}`).emit(event, data);
    }
  }

  emitToFamily(familyId: string, event: string, data: any) {
    if (this.server) {
      this.server.to(`family:${familyId}`).emit(event, data);
    }
  }

  emitToChat(conversationId: string, event: string, data: any) {
    if (this.server) {
      this.server.to(`chat:${conversationId}`).emit(event, data);
    }
  }

  private roomDenied() {
    return {
      success: false,
      error: {
        code: ErrorCode.REALTIME_ROOM_ACCESS_DENIED,
        message: 'Không thể tham gia phòng realtime',
        details: null,
      },
    };
  }

  private consumeSignalCapacity(socketId: string) {
    const now = Date.now();
    const current = this.signalWindows.get(socketId);
    if (!current || now - current.startedAt >= CALL_SIGNAL_WINDOW_MS) {
      this.signalWindows.set(socketId, { startedAt: now, count: 1 });
      return true;
    }
    if (current.count >= CALL_SIGNAL_MAX_PER_WINDOW) return false;
    current.count++;
    return true;
  }

  private consumeTypingCapacity(key: string) {
    const now = Date.now();
    const current = this.typingWindows.get(key);
    if (!current || now - current.startedAt >= MESSAGE_TYPING_WINDOW_MS) {
      this.typingWindows.set(key, { startedAt: now, count: 1 });
      return true;
    }
    if (current.count >= MESSAGE_TYPING_MAX_PER_WINDOW) return false;
    current.count++;
    return true;
  }

  private callSignalDenied() {
    return {
      success: false,
      error: {
        code: ErrorCode.CALL_SIGNAL_NOT_ALLOWED,
        message: 'Call signaling is not allowed',
        details: null,
      },
    };
  }

  private callSignalInvalid() {
    return {
      success: false,
      error: {
        code: ErrorCode.CALL_SIGNAL_INVALID,
        message: 'Invalid Call signaling payload',
        details: null,
      },
    };
  }

  private messageTypingDenied() {
    return {
      success: false,
      error: {
        code: ErrorCode.MESSAGE_TYPING_NOT_ALLOWED,
        message: 'Message typing is not allowed',
        details: null,
      },
    };
  }

  private messageTypingInvalid() {
    return {
      success: false,
      error: {
        code: ErrorCode.MESSAGE_TYPING_INVALID,
        message: 'Invalid message typing payload',
        details: null,
      },
    };
  }

  private messageDeliveredDenied() {
    return {
      success: false,
      error: {
        code: ErrorCode.CONVERSATION_ACCESS_DENIED,
        message: 'Message delivery receipt is not allowed',
        details: null,
      },
    };
  }
}
