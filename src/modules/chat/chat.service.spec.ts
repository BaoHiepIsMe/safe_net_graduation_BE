import { ErrorCode } from '../../common/constants/error-codes';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ChatRepository } from './chat.repository';
import { ChatService } from './chat.service';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const FAMILY = '33333333-3333-4333-8333-333333333333';
const CONVERSATION = '44444444-4444-4444-8444-444444444444';
const MESSAGE = '55555555-5555-4555-8555-555555555555';
const CLIENT = '66666666-6666-4666-8666-666666666666';
const now = new Date('2030-01-01T00:00:00Z');
const message = {
  id: MESSAGE,
  conversationId: CONVERSATION,
  senderUserId: USER,
  type: 'text',
  content: 'Help is on the way',
  createdAt: now,
  sender: { id: USER, fullName: 'User', avatarUrl: null },
};

describe('ChatService', () => {
  const setup = () => {
    const repository = {
      claimDueMessageNotifications: jest
        .fn()
        .mockResolvedValue([{ id: MESSAGE }]),
      completeMessageNotification: jest.fn(),
      getOrCreateDirect: jest.fn().mockResolvedValue({
        outcome: 'created',
        conversationId: CONVERSATION,
      }),
      createGroup: jest.fn().mockResolvedValue({
        outcome: 'created',
        conversationId: CONVERSATION,
      }),
      listVisible: jest.fn().mockResolvedValue([]),
      detail: jest.fn().mockResolvedValue({
        access: {
          conversation: {
            id: CONVERSATION,
            familyId: FAMILY,
            type: 'direct',
            title: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        members: [],
        unreadCount: 0,
      }),
      listMembers: jest.fn().mockResolvedValue([]),
      searchMessages: jest.fn().mockResolvedValue([]),
      addGroupMember: jest.fn().mockResolvedValue({
        outcome: 'added',
        message: { ...message, type: 'system', content: 'member_added' },
      }),
      leaveGroup: jest.fn().mockResolvedValue({
        ...message,
        type: 'system',
        content: 'member_left',
      }),
      clearHistory: jest.fn().mockResolvedValue({ historyClearedAt: now }),
      hideMessageForSelf: jest.fn().mockResolvedValue({
        conversationId: CONVERSATION,
        messageId: MESSAGE,
        hiddenMessageVersion: 1,
      }),
      setPreferences: jest.fn().mockResolvedValue(true),
      removeGroupMember: jest.fn().mockResolvedValue({ outcome: 'removed' }),
      sendMessage: jest.fn().mockResolvedValue({
        outcome: 'created',
        message,
        recipientUserIds: [USER, OTHER],
      }),
      resolveConversationRecipients: jest.fn().mockResolvedValue([OTHER]),
      history: jest.fn().mockResolvedValue({ outcome: 'listed', messages: [] }),
      historyAfter: jest
        .fn()
        .mockResolvedValue({ outcome: 'listed', messages: [] }),
      markRead: jest.fn().mockResolvedValue({
        outcome: 'updated',
        access: { lastReadMessageId: MESSAGE, lastReadAt: now },
      }),
      markDelivered: jest.fn().mockResolvedValue({
        outcome: 'updated',
        lastDeliveredMessageId: MESSAGE,
      }),
      hasAccess: jest.fn().mockResolvedValue(true),
      setReaction: jest.fn().mockResolvedValue({
        outcome: 'ok',
        conversationId: CONVERSATION,
        recipientUserIds: [USER, OTHER],
      }),
      removeReaction: jest.fn().mockResolvedValue({
        outcome: 'ok',
        conversationId: CONVERSATION,
        recipientUserIds: [USER, OTHER],
      }),
      unsendMessage: jest.fn().mockResolvedValue({
        outcome: 'deleted',
        conversationId: CONVERSATION,
        mediaPath: `${CONVERSATION}/${USER}/img.jpg`,
        recipientUserIds: [USER, OTHER],
      }),
      unreadCount: jest.fn().mockResolvedValue(2),
    };
    const notifications = { processMessage: jest.fn().mockResolvedValue([]) };
    const realtime = { emitToUser: jest.fn() };
    const storageFrom = {
      createSignedUploadUrl: jest.fn().mockResolvedValue({
        data: { signedUrl: 'https://upload.signed/url', token: 'tok-1' },
        error: null,
      }),
      createSignedUrls: jest.fn().mockResolvedValue({
        data: [
          {
            path: `${CONVERSATION}/img.jpg`,
            signedUrl: 'https://download.signed/img.jpg',
          },
        ],
        error: null,
      }),
      remove: jest.fn().mockResolvedValue({ data: [], error: null }),
    };
    const supabase = {
      getAdminAuthClient: jest.fn().mockReturnValue({
        storage: { from: jest.fn().mockReturnValue(storageFrom) },
      }),
    };
    return {
      repository,
      notifications,
      realtime,
      storageFrom,
      service: new ChatService(
        repository as unknown as ChatRepository,
        notifications as unknown as NotificationsService,
        realtime as unknown as RealtimeGateway,
        supabase as unknown as SupabaseService,
      ),
    };
  };

  it('reports the total once, on the first page of a conversation search', async () => {
    const { repository, service } = setup();
    const query = { query: 'help', limit: 1, filter: 'all' as const };
    const row = { id: MESSAGE, conversationId: CONVERSATION, createdAt: now };
    repository.searchMessages.mockResolvedValue([
      { ...row, total: 2 },
      { ...row, id: CLIENT, total: 2 },
    ]);

    const first = await service.search(USER, {
      ...query,
      conversationId: CONVERSATION,
    });
    expect(first.data).toEqual([row]);
    expect(first.pagination).toMatchObject({ total: 2, hasMore: true });
    expect(first.pagination.nextCursor).not.toBeNull();

    repository.searchMessages.mockResolvedValue([]);
    const scoped = { ...query, conversationId: CONVERSATION };
    const none = await service.search(USER, scoped);
    expect(none.pagination.total).toBe(0);
    const next = await service.search(USER, {
      ...scoped,
      cursor: first.pagination.nextCursor!,
    });
    expect(next.pagination.total).toBeNull();
    const everywhere = await service.search(USER, query);
    expect(everywhere.pagination.total).toBeNull();
  });

  it('passes on the total of shared items, and only when it was counted', async () => {
    const { repository, service } = setup();
    repository.history.mockResolvedValue({
      outcome: 'listed',
      messages: [],
      total: 0,
    });
    const counted = await service.history(USER, CONVERSATION, {
      limit: 1,
      type: 'image',
    });
    expect(counted.pagination).toMatchObject({ total: 0 });

    repository.history.mockResolvedValue({ outcome: 'listed', messages: [] });
    const plain = await service.history(USER, CONVERSATION, { limit: 1 });
    expect(plain.pagination).not.toHaveProperty('total');
  });

  it('gets or creates a direct conversation from authenticated actor scope', async () => {
    const { repository, service } = setup();
    await service.createDirect(USER, FAMILY, OTHER);
    expect(repository.getOrCreateDirect).toHaveBeenCalledWith(
      USER,
      FAMILY,
      OTHER,
    );
  });

  it('only reports a history clear to the same account', async () => {
    const { service, repository, realtime } = setup();
    await expect(service.clearHistory(USER, CONVERSATION)).resolves.toEqual({
      historyClearedAt: now,
    });
    expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER,
      'conversation.historyCleared',
      {
        conversationId: CONVERSATION,
        historyClearedAt: now,
      },
    );
    expect(repository.resolveConversationRecipients).not.toHaveBeenCalled();
  });

  it('publishes a private message hide to the actor without notifying peers', async () => {
    const { repository, service, realtime, notifications } = setup();
    const payload = {
      conversationId: CONVERSATION,
      messageId: MESSAGE,
      hiddenMessageVersion: 1,
    };
    await expect(service.hideMessageForSelf(USER, MESSAGE)).resolves.toEqual(
      payload,
    );
    expect(repository.hideMessageForSelf).toHaveBeenCalledWith(USER, MESSAGE);
    expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER,
      'message.hiddenForSelf',
      payload,
    );
    expect(notifications.processMessage).not.toHaveBeenCalled();
    repository.hideMessageForSelf.mockResolvedValueOnce(null);
    await expect(
      service.hideMessageForSelf(OTHER, MESSAGE),
    ).rejects.toMatchObject({
      code: ErrorCode.MESSAGE_NOT_FOUND,
    });
    expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
  });

  it('publishes join and leave as system messages without push notifications', async () => {
    const { service, realtime, notifications } = setup();
    await service.addMember(USER, CONVERSATION, OTHER);
    await service.leaveGroup(USER, CONVERSATION);
    for (const groupEvent of ['member_added', 'member_left']) {
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        OTHER,
        'message.created',
        expect.objectContaining({ type: 'system', groupEvent }),
      );
    }
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      USER,
      'conversation.changed',
      {
        conversationId: CONVERSATION,
      },
    );
    expect(notifications.processMessage).not.toHaveBeenCalled();
  });

  it('stores an eight-hour mute using the existing expiration timestamp', async () => {
    const { service, repository } = setup();
    const start = Date.now();
    await service.updatePreferences(USER, CONVERSATION, { mute: 'eightHours' });
    const expiration = repository.setPreferences.mock.calls[0][2]
      .mutedUntil as Date;
    expect(expiration.getTime()).toBeGreaterThanOrEqual(start + 8 * 3_600_000);
    expect(expiration.getTime()).toBeLessThanOrEqual(
      Date.now() + 8 * 3_600_000,
    );
  });

  it('returns the same logical direct conversation when it already exists', async () => {
    const { repository, service } = setup();
    repository.getOrCreateDirect.mockResolvedValue({
      outcome: 'existing',
      conversationId: CONVERSATION,
    });
    await expect(
      service.createDirect(USER, FAMILY, OTHER),
    ).resolves.toMatchObject({ created: false });
  });

  it.each(['forbidden', 'self'] as const)(
    'rejects invalid direct creation: %s',
    async (outcome) => {
      const { repository, service } = setup();
      repository.getOrCreateDirect.mockResolvedValue({ outcome });
      await expect(
        service.createDirect(USER, FAMILY, OTHER),
      ).rejects.toBeDefined();
    },
  );

  it('requires current manager-controlled group creation targets', async () => {
    const { repository, service } = setup();
    repository.createGroup.mockResolvedValue({ outcome: 'invalid_target' });
    await expect(
      service.createGroup(USER, FAMILY, { title: 'Group', memberIds: [OTHER] }),
    ).rejects.toMatchObject({ code: ErrorCode.CONVERSATION_INVALID_STATE });
  });

  it('persists before private realtime and Notification orchestration', async () => {
    const { repository, realtime, notifications, service } = setup();
    await service.send(USER, CONVERSATION, {
      clientMessageId: CLIENT,
      content: 'Help is on the way',
    });
    expect(repository.sendMessage).toHaveBeenCalledWith(
      USER,
      CONVERSATION,
      expect.any(Object),
      expect.stringMatching(/^[0-9a-f]{64}$/),
    );
    expect(realtime.emitToUser).toHaveBeenCalledTimes(2);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      OTHER,
      'message.created',
      expect.objectContaining({ id: MESSAGE }),
    );
    expect(notifications.processMessage).toHaveBeenCalledWith(MESSAGE);
  });

  it('does not redeliver an idempotently reused message', async () => {
    const { repository, realtime, notifications, service } = setup();
    repository.sendMessage.mockResolvedValue({ outcome: 'reused', message });
    await expect(
      service.send(USER, CONVERSATION, {
        clientMessageId: CLIENT,
        content: message.content,
      }),
    ).resolves.toMatchObject({ id: MESSAGE, created: false });
    expect(realtime.emitToUser).not.toHaveBeenCalled();
    expect(notifications.processMessage).not.toHaveBeenCalled();
  });

  it('rejects conflicting reuse of a client message id', async () => {
    const { repository, service } = setup();
    repository.sendMessage.mockResolvedValue({ outcome: 'conflict' });
    await expect(
      service.send(USER, CONVERSATION, {
        clientMessageId: CLIENT,
        content: 'different',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.MESSAGE_IDEMPOTENCY_CONFLICT });
  });

  it('keeps the committed message when Socket and Notification transports fail', async () => {
    const { realtime, notifications, service } = setup();
    realtime.emitToUser.mockImplementation(() => {
      throw new Error('socket');
    });
    notifications.processMessage.mockRejectedValue(new Error('fcm path'));
    await expect(
      service.send(USER, CONVERSATION, {
        clientMessageId: CLIENT,
        content: message.content,
      }),
    ).resolves.toMatchObject({ id: MESSAGE });
  });

  it('does not deliver when message persistence rejects access', async () => {
    const { repository, realtime, notifications, service } = setup();
    repository.sendMessage.mockResolvedValue({ outcome: 'forbidden' });
    await expect(
      service.send(USER, CONVERSATION, {
        clientMessageId: CLIENT,
        content: message.content,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONVERSATION_NOT_FOUND });
    expect(realtime.emitToUser).not.toHaveBeenCalled();
    expect(notifications.processMessage).not.toHaveBeenCalled();
  });

  it('uses a bounded opaque history cursor', async () => {
    const { repository, service } = setup();
    repository.history.mockResolvedValue({
      outcome: 'listed',
      messages: [message, { ...message, id: CLIENT }],
    });
    const result = await service.history(USER, CONVERSATION, { limit: 1 });
    expect(result.pagination).toMatchObject({ hasMore: true, limit: 1 });
    expect(result.pagination.nextCursor).toEqual(expect.any(String));
  });

  it('returns only messages after the given one, newest first', async () => {
    const { repository, service } = setup();
    const older = { ...message, id: CLIENT };
    repository.historyAfter.mockResolvedValue({
      outcome: 'listed',
      messages: [older, message],
    });
    const result = await service.history(USER, CONVERSATION, {
      limit: 30,
      after: MESSAGE,
    });
    expect(repository.historyAfter).toHaveBeenCalledWith(
      USER,
      CONVERSATION,
      MESSAGE,
      30,
    );
    expect(repository.history).not.toHaveBeenCalled();
    expect(result.data.map((m: { id: string }) => m.id)).toEqual([
      message.id,
      CLIENT,
    ]);
    expect(result.pagination).toEqual({
      limit: 30,
      hasMore: false,
      nextCursor: null,
    });
  });

  it('says when more messages missed than one page', async () => {
    const { repository, service } = setup();
    repository.historyAfter.mockResolvedValue({
      outcome: 'listed',
      messages: [message, { ...message, id: CLIENT }],
    });
    const result = await service.history(USER, CONVERSATION, {
      limit: 1,
      after: MESSAGE,
    });
    expect(result.data).toHaveLength(1);
    expect(result.pagination.hasMore).toBe(true);
  });

  it('rejects an unknown sync anchor and a foreign conversation', async () => {
    const { repository, service } = setup();
    repository.historyAfter.mockResolvedValue({ outcome: 'anchor_not_found' });
    await expect(
      service.history(USER, CONVERSATION, { limit: 30, after: MESSAGE }),
    ).rejects.toMatchObject({ code: ErrorCode.MESSAGE_NOT_FOUND });
    repository.historyAfter.mockResolvedValue({ outcome: 'forbidden' });
    await expect(
      service.history(USER, CONVERSATION, { limit: 30, after: MESSAGE }),
    ).rejects.toMatchObject({ code: ErrorCode.CONVERSATION_NOT_FOUND });
  });

  it('returns not found for stale/foreign history membership', async () => {
    const { repository, service } = setup();
    repository.history.mockResolvedValue({ outcome: 'forbidden' });
    await expect(
      service.history(USER, CONVERSATION, { limit: 30 }),
    ).rejects.toMatchObject({ code: ErrorCode.CONVERSATION_NOT_FOUND });
  });

  it('advances a per-user conversation cursor and exposes no per-message receipt', async () => {
    const { service } = setup();
    await expect(
      service.markRead(USER, CONVERSATION, MESSAGE),
    ).resolves.toEqual({
      conversationId: CONVERSATION,
      lastReadMessageId: MESSAGE,
      lastReadAt: now,
      updated: true,
    });
  });

  it('emits message.seen to other conversation members when read cursor advances', async () => {
    const { repository, service, realtime } = setup();
    await service.markRead(USER, CONVERSATION, MESSAGE);
    expect(repository.resolveConversationRecipients).toHaveBeenCalledWith(
      CONVERSATION,
      USER,
    );
    expect(realtime.emitToUser).toHaveBeenCalledWith(OTHER, 'message.seen', {
      conversationId: CONVERSATION,
      userId: USER,
      lastReadMessageId: MESSAGE,
    });
  });

  it('returns lastReadMessageId for each member in members()', async () => {
    const { repository, service } = setup();
    repository.listMembers.mockResolvedValue([
      {
        userId: OTHER,
        joinedAt: now,
        lastReadMessageId: MESSAGE,
        profile: { fullName: 'Other', avatarUrl: null },
      },
    ]);
    const res = await service.members(USER, CONVERSATION);
    expect(res.data[0]).toEqual({
      userId: OTHER,
      fullName: 'Other',
      avatarUrl: null,
      joinedAt: now,
      lastReadMessageId: MESSAGE,
      lastDeliveredMessageId: null,
    });
  });

  it('treats an older read cursor as an idempotent no-op', async () => {
    const { repository, service } = setup();
    repository.markRead.mockResolvedValue({
      outcome: 'unchanged',
      access: { lastReadMessageId: MESSAGE, lastReadAt: now },
    });
    await expect(
      service.markRead(USER, CONVERSATION, MESSAGE),
    ).resolves.toMatchObject({ updated: false });
  });

  it('protects group membership management by current authorization', async () => {
    const { repository, service } = setup();
    repository.addGroupMember.mockResolvedValue({ outcome: 'forbidden' });
    await expect(
      service.addMember(USER, CONVERSATION, OTHER),
    ).rejects.toMatchObject({ code: ErrorCode.CONVERSATION_NOT_FOUND });
  });

  it('returns an owner-scoped unread count', async () => {
    const { service } = setup();
    await expect(service.unreadCount(USER, CONVERSATION)).resolves.toEqual({
      count: 2,
    });
  });

  it('maps call history messages with call payload', async () => {
    const { repository, service } = setup();
    repository.history.mockResolvedValue({
      outcome: 'listed',
      messages: [
        {
          ...message,
          type: 'call',
          content: 'Cuộc gọi video · 2 phút 05 giây',
          callLog: {
            id: 'call-1',
            callType: 'video',
            status: 'ended',
            durationSeconds: 125,
          },
        },
      ],
    });
    const res = await service.history(USER, CONVERSATION, { limit: 30 });
    expect(res.data[0]).toMatchObject({
      type: 'call',
      call: {
        callId: 'call-1',
        callType: 'video',
        status: 'ended',
        durationSeconds: 125,
      },
    });
  });

  it('emits message.delivered to other members when cursor advances and skips emit when unchanged', async () => {
    const { repository, realtime, service } = setup();
    await expect(
      service.markDelivered(USER, CONVERSATION, MESSAGE),
    ).resolves.toEqual({ outcome: 'updated', messageId: MESSAGE });
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      OTHER,
      'message.delivered',
      {
        conversationId: CONVERSATION,
        userId: USER,
        messageId: MESSAGE,
      },
    );

    realtime.emitToUser.mockClear();
    repository.markDelivered.mockResolvedValue({
      outcome: 'unchanged',
      lastDeliveredMessageId: MESSAGE,
    });
    await expect(
      service.markDelivered(USER, CONVERSATION, MESSAGE),
    ).resolves.toEqual({ outcome: 'unchanged', messageId: MESSAGE });
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('includes lastDeliveredMessageId in member list', async () => {
    const { repository, service } = setup();
    repository.listMembers.mockResolvedValue([
      {
        userId: OTHER,
        joinedAt: now,
        lastReadMessageId: null,
        lastDeliveredMessageId: MESSAGE,
        profile: { fullName: 'Other', avatarUrl: null },
      },
    ]);
    await expect(service.members(USER, CONVERSATION)).resolves.toEqual({
      data: [
        {
          userId: OTHER,
          fullName: 'Other',
          avatarUrl: null,
          joinedAt: now,
          lastReadMessageId: null,
          lastDeliveredMessageId: MESSAGE,
        },
      ],
    });
  });

  it('issues signed upload URL for authorized members and rejects non-members or bad MIME', async () => {
    const { repository, storageFrom, service } = setup();
    const res = await service.createAttachment(USER, CONVERSATION, {
      kind: 'image',
      contentType: 'image/jpeg',
      size: 1024,
    });
    expect(res.mediaPath).toMatch(
      new RegExp(`^${CONVERSATION}/${USER}/[0-9a-f-]+\\.jpg$`),
    );
    expect(res.uploadUrl).toBe('https://upload.signed/url');
    expect(storageFrom.createSignedUploadUrl).toHaveBeenCalledWith(
      res.mediaPath,
    );

    await expect(
      service.createAttachment(USER, CONVERSATION, {
        kind: 'image',
        contentType: 'application/pdf',
        size: 1024,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_FILE_TYPE });

    repository.hasAccess.mockResolvedValueOnce(false);
    await expect(
      service.createAttachment(USER, CONVERSATION, {
        kind: 'image',
        contentType: 'image/jpeg',
        size: 1024,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONVERSATION_NOT_FOUND });
  });

  it('rejects cross-conversation mediaPath and signs download URLs (1h TTL) in history', async () => {
    const { repository, storageFrom, service } = setup();
    await expect(
      service.send(USER, CONVERSATION, {
        clientMessageId: CLIENT,
        type: 'image',
        mediaPath: `${OTHER}/hack.jpg`,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

    repository.history.mockResolvedValueOnce({
      outcome: 'listed',
      messages: [
        {
          ...message,
          type: 'image',
          content: '📷 Ảnh',
          mediaUrl: `${CONVERSATION}/img.jpg`,
          mediaDurationMs: null,
        },
      ],
    });
    const hist = await service.history(USER, CONVERSATION, { limit: 30 });
    expect(storageFrom.createSignedUrls).toHaveBeenCalledWith(
      [`${CONVERSATION}/img.jpg`],
      3600,
    );
    expect(hist.data[0]).toMatchObject({
      type: 'image',
      media: {
        url: 'https://download.signed/img.jpg',
        path: `${CONVERSATION}/img.jpg`,
        durationMs: null,
      },
    });
  });

  it.each([
    ['another member upload', `${CONVERSATION}/${OTHER}/img.jpg`, 'image'],
    ['legacy path without user segment', `${CONVERSATION}/img.jpg`, 'image'],
    ['nested path', `${CONVERSATION}/${USER}/a/img.jpg`, 'image'],
    ['extension not matching type', `${CONVERSATION}/${USER}/a.m4a`, 'image'],
    ['missing file name', `${CONVERSATION}/${USER}/`, 'audio'],
  ] as const)(
    'rejects a mediaPath that is not the sender own upload: %s',
    async (_label, mediaPath, type) => {
      const { repository, service } = setup();
      await expect(
        service.send(USER, CONVERSATION, {
          clientMessageId: CLIENT,
          type,
          mediaPath,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
      expect(repository.sendMessage).not.toHaveBeenCalled();
    },
  );

  it('accepts the sender own uploaded mediaPath', async () => {
    const { repository, service } = setup();
    await service.send(USER, CONVERSATION, {
      clientMessageId: CLIENT,
      type: 'audio',
      mediaPath: `${CONVERSATION}/${USER}/voice.m4a`,
      durationMs: 1000,
    });
    expect(repository.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another member object', `${CONVERSATION}/${OTHER}/img.jpg`],
    ['legacy object', `${CONVERSATION}/img.jpg`],
    ['object still referenced', null],
  ])(
    'unsend never removes a Storage object it does not own: %s',
    async (_label, mediaPath) => {
      const { repository, storageFrom, service } = setup();
      repository.unsendMessage.mockResolvedValueOnce({
        outcome: 'deleted',
        conversationId: CONVERSATION,
        mediaPath,
        recipientUserIds: [USER],
      });
      await service.unsendMessage(USER, MESSAGE);
      expect(storageFrom.remove).not.toHaveBeenCalled();
    },
  );

  it('sets and removes reactions and broadcasts message.reaction', async () => {
    const { realtime, service } = setup();
    await service.setReaction(USER, MESSAGE, '❤️');
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      OTHER,
      'message.reaction',
      {
        messageId: MESSAGE,
        conversationId: CONVERSATION,
        userId: USER,
        emoji: '❤️',
      },
    );

    realtime.emitToUser.mockClear();
    await service.removeReaction(USER, MESSAGE);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      OTHER,
      'message.reaction',
      {
        messageId: MESSAGE,
        conversationId: CONVERSATION,
        userId: USER,
        emoji: null,
      },
    );
  });

  it('unsends only for sender, removes storage object, emits message.deleted, and strips deleted content/media', async () => {
    const { repository, realtime, storageFrom, service } = setup();
    await service.unsendMessage(USER, MESSAGE);
    expect(storageFrom.remove).toHaveBeenCalledWith([
      `${CONVERSATION}/${USER}/img.jpg`,
    ]);
    expect(realtime.emitToUser).toHaveBeenCalledWith(OTHER, 'message.deleted', {
      messageId: MESSAGE,
      conversationId: CONVERSATION,
    });

    repository.unsendMessage.mockResolvedValueOnce({ outcome: 'not_sender' });
    await expect(service.unsendMessage(OTHER, MESSAGE)).rejects.toMatchObject({
      code: ErrorCode.MESSAGE_ACCESS_DENIED,
    });

    repository.history.mockResolvedValueOnce({
      outcome: 'listed',
      messages: [
        {
          ...message,
          type: 'image',
          content: 'secret',
          mediaUrl: `${CONVERSATION}/img.jpg`,
          deletedAt: now,
        },
      ],
    });
    const hist = await service.history(USER, CONVERSATION, { limit: 30 });
    expect(hist.data[0].content).toBe('');
    expect(hist.data[0].isDeleted).toBe(true);
    expect((hist.data[0] as any).media).toBeUndefined();
  });

  it('keeps a failed notification due and acknowledges the successful retry', async () => {
    const { repository, service, notifications } = setup();
    notifications.processMessage.mockRejectedValueOnce(
      new Error('temporary failure'),
    );
    await service.repairNotifications();
    expect(repository.completeMessageNotification).not.toHaveBeenCalled();
    await service.repairNotifications();
    expect(repository.completeMessageNotification).toHaveBeenCalledWith(
      MESSAGE,
    );
  });
});
