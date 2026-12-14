import { RealtimeGateway } from './realtime.gateway';
import { PrismaService } from '../database/prisma.service';
import { SupabaseService } from '../supabase/supabase.service';
import { RealtimeRoomAuthorizationService } from './realtime-room-authorization.service';
import { ErrorCode } from '../../common/constants/error-codes';
import { ModuleRef } from '@nestjs/core';
import { CallSignalingService } from '../../modules/calls/call-signaling.service';
import { ChatRepository } from '../../modules/chat/chat.repository';
import { LocationWatchService } from '../../modules/locations/location-watch.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const FAMILY_ID = '33333333-3333-4333-8333-333333333333';
const CALL_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';
const CONV_ID = '66666666-6666-4666-8666-666666666666';

describe('RealtimeGateway', () => {
  const supabase = { verifyToken: jest.fn() };
  const roomAuthorization = {
    authorize: jest.fn(),
    hasConversationMembership: jest.fn(),
  };
  const signaling = { authorize: jest.fn() };
  const chatRepo = {
    resolveConversationRecipients: jest.fn(),
    markDelivered: jest.fn(),
  };
  const locationWatch = {
    startWatch: jest.fn().mockResolvedValue({
      allowed: true,
      targetCount: 1,
      expiresAt: new Date().toISOString(),
    }),
    stopWatch: jest.fn(),
    handleDisconnect: jest.fn(),
  };
  const prisma = {
    familyMember: { findMany: jest.fn().mockResolvedValue([]) },
    profile: { update: jest.fn().mockResolvedValue({}) },
  };
  const moduleRef = {
    get: jest.fn((token) => {
      if (token === CallSignalingService) return signaling;
      if (token === ChatRepository) return chatRepo;
      if (token === LocationWatchService) return locationWatch;
      if (token === PrismaService) return prisma;
      return null;
    }),
  };
  let gateway: RealtimeGateway;

  beforeEach(() => {
    jest.clearAllMocks();
    gateway = new RealtimeGateway(
      supabase as unknown as SupabaseService,
      roomAuthorization as unknown as RealtimeRoomAuthorizationService,
      moduleRef as unknown as ModuleRef,
    );
  });

  it('relays an authorized bounded offer only to the derived participant', async () => {
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    (gateway as any).server = { to };
    const client: any = {
      id: 'socket-1',
      handshake: { auth: { token: 'verified' }, headers: {} },
      join: jest.fn(),
      disconnect: jest.fn(),
    };
    supabase.verifyToken.mockResolvedValue({ id: USER_ID });
    signaling.authorize.mockResolvedValue({ targetUserId: OTHER_ID });
    await gateway.handleConnection(client);
    const result = await gateway.handleCallSignal(client, {
      callId: CALL_ID,
      signalType: 'offer',
      payload: { type: 'offer', sdp: 'v=0' },
    });
    expect(signaling.authorize).toHaveBeenCalledWith(USER_ID, CALL_ID, 'offer');
    expect(to).toHaveBeenCalledWith(`user:${OTHER_ID}`);
    expect(emit).toHaveBeenCalledWith(
      'call.signal',
      expect.objectContaining({
        callId: CALL_ID,
        fromUserId: USER_ID,
      }),
    );
    expect(result.success).toBe(true);
  });

  it.each([
    [
      'target override',
      {
        callId: CALL_ID,
        signalType: 'offer',
        payload: { type: 'offer', sdp: 'v=0' },
        targetUserId: OTHER_ID,
      },
    ],
    ['unknown signal', { callId: CALL_ID, signalType: 'custom', payload: {} }],
    [
      'oversized SDP',
      {
        callId: CALL_ID,
        signalType: 'offer',
        payload: { type: 'offer', sdp: 'x'.repeat(16_385) },
      },
    ],
  ])('rejects invalid signaling: %s', async (_label, payload) => {
    const client: any = {
      id: 'socket-1',
      handshake: { auth: { token: 'verified' }, headers: {} },
      join: jest.fn(),
      disconnect: jest.fn(),
    };
    supabase.verifyToken.mockResolvedValue({ id: USER_ID });
    await gateway.handleConnection(client);
    const result: any = await gateway.handleCallSignal(client, payload);
    expect(result.error.code).toBe(ErrorCode.CALL_SIGNAL_INVALID);
  });

  it('rejects unrelated, terminal or membership-revoked signaling', async () => {
    const client: any = {
      id: 'socket-1',
      handshake: { auth: { token: 'verified' }, headers: {} },
      join: jest.fn(),
      disconnect: jest.fn(),
    };
    supabase.verifyToken.mockResolvedValue({ id: USER_ID });
    signaling.authorize.mockResolvedValue(null);
    await gateway.handleConnection(client);
    const result: any = await gateway.handleCallSignal(client, {
      callId: CALL_ID,
      signalType: 'ice_candidate',
      payload: { candidate: 'candidate:bounded' },
    });
    expect(result.error.code).toBe(ErrorCode.CALL_SIGNAL_NOT_ALLOWED);
  });

  it('disconnects an unauthenticated socket', async () => {
    const client: any = {
      id: 'socket-1',
      handshake: { auth: {}, headers: {} },
      disconnect: jest.fn(),
    };
    await gateway.handleConnection(client);
    expect(client.disconnect).toHaveBeenCalled();
  });

  it('joins only a room approved by the authorization service', async () => {
    const client: any = {
      id: 'socket-1',
      handshake: { auth: { token: 'verified' }, headers: {} },
      join: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn(),
    };
    supabase.verifyToken.mockResolvedValue({ id: USER_ID });
    roomAuthorization.authorize.mockResolvedValue({
      type: 'family',
      resourceId: FAMILY_ID,
      name: `family:${FAMILY_ID}`,
    });
    await gateway.handleConnection(client);
    const result = await gateway.handleJoinRoom(client, {
      room: `family:${FAMILY_ID}`,
    });
    expect(client.join).toHaveBeenCalledWith(`family:${FAMILY_ID}`);
    expect(result.success).toBe(true);
  });

  it('returns a stable denial without joining unauthorized rooms', async () => {
    const client: any = {
      id: 'socket-1',
      handshake: { auth: { token: 'verified' }, headers: {} },
      join: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn(),
    };
    supabase.verifyToken.mockResolvedValue({ id: USER_ID });
    roomAuthorization.authorize.mockResolvedValue(null);
    await gateway.handleConnection(client);
    client.join.mockClear();
    const result: any = await gateway.handleJoinRoom(client, {
      room: `family:${FAMILY_ID}`,
    });
    expect(client.join).not.toHaveBeenCalled();
    expect(result.error.code).toBe(ErrorCode.REALTIME_ROOM_ACCESS_DENIED);
  });

  describe('message.typing', () => {
    it('relays typing event to other conversation members when authorized', async () => {
      const emit = jest.fn();
      const to = jest.fn().mockReturnValue({ emit });
      (gateway as any).server = { to };
      const client: any = {
        id: 'socket-1',
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockResolvedValue({ id: USER_ID });
      roomAuthorization.hasConversationMembership.mockResolvedValue(true);
      chatRepo.resolveConversationRecipients.mockResolvedValue([OTHER_ID]);

      await gateway.handleConnection(client);
      const result = await gateway.handleMessageTyping(client, {
        conversationId: CONV_ID,
      });

      expect(roomAuthorization.hasConversationMembership).toHaveBeenCalledWith(
        USER_ID,
        CONV_ID,
      );
      expect(chatRepo.resolveConversationRecipients).toHaveBeenCalledWith(
        CONV_ID,
        USER_ID,
      );
      expect(to).toHaveBeenCalledWith(`user:${OTHER_ID}`);
      expect(emit).toHaveBeenCalledWith('message.typing', {
        conversationId: CONV_ID,
        userId: USER_ID,
      });
      expect(result.success).toBe(true);
    });

    it('rejects typing event with invalid payload', async () => {
      const client: any = {
        id: 'socket-1',
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockResolvedValue({ id: USER_ID });
      await gateway.handleConnection(client);

      const result: any = await gateway.handleMessageTyping(client, {
        conversationId: 'not-a-uuid',
      });
      expect(result.error.code).toBe(ErrorCode.MESSAGE_TYPING_INVALID);
    });

    it('rejects typing event if user is not a conversation member', async () => {
      const client: any = {
        id: 'socket-1',
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockResolvedValue({ id: USER_ID });
      roomAuthorization.hasConversationMembership.mockResolvedValue(false);
      await gateway.handleConnection(client);

      const result: any = await gateway.handleMessageTyping(client, {
        conversationId: CONV_ID,
      });
      expect(result.error.code).toBe(ErrorCode.MESSAGE_TYPING_NOT_ALLOWED);
    });

    it('rate-limits typing events exceeding window threshold', async () => {
      const client: any = {
        id: 'socket-1',
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockResolvedValue({ id: USER_ID });
      roomAuthorization.hasConversationMembership.mockResolvedValue(true);
      chatRepo.resolveConversationRecipients.mockResolvedValue([]);
      await gateway.handleConnection(client);

      // Consume up to capacity (max 5)
      for (let i = 0; i < 5; i++) {
        const res = await gateway.handleMessageTyping(client, {
          conversationId: CONV_ID,
        });
        expect(res.success).toBe(true);
      }

      // 6th call should be rejected
      const rateLimited: any = await gateway.handleMessageTyping(client, {
        conversationId: CONV_ID,
      });
      expect(rateLimited.error.code).toBe(ErrorCode.MESSAGE_TYPING_NOT_ALLOWED);
    });
  });

  describe('message.delivered', () => {
    it('advances delivery cursor via ChatRepository, emits to other members, and rejects non-members', async () => {
      const emit = jest.fn();
      const to = jest.fn().mockReturnValue({ emit });
      (gateway as any).server = { to };
      const client: any = {
        id: 'socket-1',
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockResolvedValue({ id: USER_ID });
      await gateway.handleConnection(client);

      chatRepo.markDelivered.mockResolvedValueOnce({
        outcome: 'updated',
        lastDeliveredMessageId: CALL_ID,
      });
      chatRepo.resolveConversationRecipients.mockResolvedValueOnce([OTHER_ID]);
      const ok: any = await gateway.handleMessageDelivered(client, {
        conversationId: CONV_ID,
        messageId: CALL_ID,
      });
      expect(chatRepo.markDelivered).toHaveBeenCalledWith(
        USER_ID,
        CONV_ID,
        CALL_ID,
      );
      expect(to).toHaveBeenCalledWith(`user:${OTHER_ID}`);
      expect(emit).toHaveBeenCalledWith('message.delivered', {
        conversationId: CONV_ID,
        userId: USER_ID,
        messageId: CALL_ID,
      });
      expect(ok).toEqual({
        success: true,
        data: { conversationId: CONV_ID, messageId: CALL_ID, updated: true },
      });

      chatRepo.markDelivered.mockResolvedValueOnce({ outcome: 'forbidden' });
      const denied: any = await gateway.handleMessageDelivered(client, {
        conversationId: CONV_ID,
        messageId: CALL_ID,
      });
      expect(denied.success).toBe(false);
      expect(denied.error.code).toBe(ErrorCode.CONVERSATION_ACCESS_DENIED);
    });
  });

  describe('presence.changed', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      gateway.onModuleDestroy();
      jest.useRealTimers();
    });

    it('emits presence only to family peers, and suppresses offline if reconnected within 30s', async () => {
      const emit = jest.fn();
      const to = jest.fn().mockReturnValue({ emit });
      (gateway as any).server = { to };
      prisma.familyMember.findMany
        .mockResolvedValueOnce([{ familyId: FAMILY_ID }])
        .mockResolvedValueOnce([{ userId: OTHER_ID }]);

      const client1: any = {
        id: 'socket-1',
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockResolvedValue({ id: USER_ID });
      await gateway.handleConnection(client1);
      await Promise.resolve();
      await Promise.resolve();

      expect(to).toHaveBeenCalledWith(`user:${OTHER_ID}`);
      expect(to).not.toHaveBeenCalledWith(`user:${USER_ID}`);
      expect(emit).toHaveBeenCalledWith('presence.changed', {
        userId: USER_ID,
        online: true,
        lastSeenAt: null,
      });

      // Disconnect and reconnect within 10s (< 30s grace) -> no offline event
      emit.mockClear();
      gateway.handleDisconnect(client1);
      jest.advanceTimersByTime(10_000);
      expect(gateway.isUserOnline(USER_ID)).toBe(true);

      const client2: any = { ...client1, id: 'socket-2' };
      await gateway.handleConnection(client2);
      jest.advanceTimersByTime(30_000);
      await Promise.resolve();
      expect(emit).not.toHaveBeenCalled();

      // Disconnect and stay disconnected > 30s -> persists lastSeenAt and emits offline
      prisma.familyMember.findMany
        .mockResolvedValueOnce([{ familyId: FAMILY_ID }])
        .mockResolvedValueOnce([{ userId: OTHER_ID }]);
      gateway.handleDisconnect(client2);
      jest.advanceTimersByTime(30_000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: USER_ID } }),
      );
      expect(emit).toHaveBeenCalledWith(
        'presence.changed',
        expect.objectContaining({ userId: USER_ID, online: false }),
      );
    });

    it('does not register a socket that disconnected while its token was being verified', async () => {
      const emit = jest.fn();
      (gateway as any).server = { to: jest.fn().mockReturnValue({ emit }) };
      const client: any = {
        id: 'socket-dropped',
        disconnected: false,
        handshake: { auth: { token: 'verified' }, headers: {} },
        join: jest.fn(),
        disconnect: jest.fn(),
      };
      supabase.verifyToken.mockImplementation(() => {
        // The client drops mid-verification: Socket.IO runs handleDisconnect
        // before handleConnection resumes.
        client.disconnected = true;
        gateway.handleDisconnect(client);
        return Promise.resolve({ id: USER_ID });
      });

      await gateway.handleConnection(client);
      await Promise.resolve();

      expect(client.join).not.toHaveBeenCalled();
      expect(gateway.isUserOnline(USER_ID)).toBe(false);
      expect(emit).not.toHaveBeenCalled();
      expect((gateway as any).authenticatedUsers.has(client.id)).toBe(false);
    });
  });

  it('takes a removed member out of the family rooms it no longer may read', async () => {
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    const leave = jest.fn();
    const socket = {
      rooms: new Set([
        'socket-1',
        `user:${USER_ID}`,
        `family:${FAMILY_ID}`,
        `family:${OTHER_ID}`,
        `member:${OTHER_ID}`,
        `chat:${CONV_ID}`,
      ]),
      leave,
    };
    const fetchSockets = jest.fn().mockResolvedValue([socket]);
    const inRoom = jest.fn().mockReturnValue({ fetchSockets });
    (gateway as any).server = { to, in: inRoom };
    roomAuthorization.authorize.mockImplementation((_user, room: string) =>
      Promise.resolve(room === `chat:${CONV_ID}` ? { name: room } : null),
    );

    await gateway.revokeFamilyRooms(USER_ID, FAMILY_ID);

    expect(inRoom).toHaveBeenCalledWith(`user:${USER_ID}`);
    expect(leave.mock.calls.map((c) => c[0]).sort()).toEqual(
      [`family:${FAMILY_ID}`, `member:${OTHER_ID}`].sort(),
    );
    expect(to).toHaveBeenCalledWith(`user:${USER_ID}`);
    expect(emit).toHaveBeenCalledWith('family.membership_revoked', {
      familyId: FAMILY_ID,
    });
  });

  it('starts, stops, and cleans up location live-watch leases on disconnect', async () => {
    const client: any = {
      id: 'socket-watch-1',
      handshake: { auth: { token: 'verified' }, headers: {} },
      join: jest.fn(),
      disconnect: jest.fn(),
    };
    supabase.verifyToken.mockResolvedValue({ id: USER_ID });
    await gateway.handleConnection(client);

    const startRes: any = await gateway.handleLocationWatchStart(client, {
      familyId: FAMILY_ID,
    });
    expect(startRes.success).toBe(true);
    expect(locationWatch.startWatch).toHaveBeenCalledWith(
      'socket-watch-1',
      USER_ID,
      FAMILY_ID,
      expect.any(Object),
    );

    const stopRes = gateway.handleLocationWatchStop(client, {
      familyId: FAMILY_ID,
    });
    expect(stopRes).toEqual({ success: true });
    expect(locationWatch.stopWatch).toHaveBeenCalledWith(
      'socket-watch-1',
      FAMILY_ID,
      expect.any(Function),
    );

    gateway.handleDisconnect(client);
    expect(locationWatch.handleDisconnect).toHaveBeenCalledWith(
      'socket-watch-1',
      expect.any(Function),
    );
  });
});
