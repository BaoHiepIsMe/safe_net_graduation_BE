import { ChatRepository } from './chat.repository';
import { ConflictError } from '../../common/errors/app.error';
import type { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  chatSearchQuerySchema,
  conversationPreferenceSchema,
  editMessageSchema,
  messageHistoryQuerySchema,
} from './dto/chat.dto';

const userId = '1778a8f0-6fba-41cb-b068-f902e30c6340';
const chatId = '0e8af385-36e4-4638-9319-60ab980bead1';
const messageId = '596f037a-595d-450c-a7cd-5d59581d8781';

function fixture(type = 'group') {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    conversation: { findFirst: jest.fn(), update: jest.fn() },
    conversationMember: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'membership',
        isGroupAdmin: false,
        joinedAt: new Date('2026-12-01T00:00:00Z'),
        conversation: { id: chatId, type, familyId: 'family' },
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    familyMember: { findFirst: jest.fn() },
    userSetting: { findUnique: jest.fn() },
    conversationMessagePin: {
      deleteMany: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
    },
    conversationMessageHide: { createMany: jest.fn() },
    message: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      create: jest.fn(({ data }) => data),
      updateMany: jest.fn(),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((operation: (db: typeof tx) => Promise<unknown>) =>
      operation(tx),
    ),
  };
  return { repo: new ChatRepository(prisma as unknown as PrismaService), tx };
}

describe('Chat actions', () => {
  it('writes one private hide for the actor and keeps repeated requests idempotent', async () => {
    const { repo, tx } = fixture();
    tx.message.findUnique.mockResolvedValue({
      conversationId: chatId,
      createdAt: new Date('2026-12-02T00:00:00Z'),
    });
    tx.conversationMessageHide.createMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    tx.conversationMember.update.mockResolvedValue({ hiddenMessageVersion: 1 });
    const event = {
      conversationId: chatId,
      messageId,
      hiddenMessageVersion: 1,
    };
    await expect(repo.hideMessageForSelf(userId, messageId)).resolves.toEqual(
      event,
    );
    expect(tx.conversationMessageHide.createMany).toHaveBeenCalledWith({
      data: [{ userId, messageId }],
      skipDuplicates: true,
    });
    tx.conversationMember.findFirst.mockResolvedValue({
      id: 'membership',
      joinedAt: new Date('2026-12-01T00:00:00Z'),
      hiddenMessageVersion: 1,
    });
    await expect(repo.hideMessageForSelf(userId, messageId)).resolves.toEqual(
      event,
    );
    expect(tx.conversationMember.update).toHaveBeenCalledTimes(1);
    expect(tx.message.updateMany).not.toHaveBeenCalled();
    expect(tx.conversationMessagePin.deleteMany).not.toHaveBeenCalled();
    tx.conversationMember.findFirst.mockResolvedValue(null);
    await expect(
      repo.hideMessageForSelf('other', messageId),
    ).resolves.toBeNull();
    expect(tx.conversationMessageHide.createMany).toHaveBeenCalledTimes(2);
  });

  it('filters private hides and quoted content for the current viewer only', async () => {
    const { repo, tx } = fixture();
    const replyTo = {
      createdAt: new Date('2026-12-02T00:00:00Z'),
      content: 'P',
    };
    tx.message.findMany
      .mockResolvedValueOnce([
        { id: 'reply', replyTo: { ...replyTo, privateHides: [{ userId }] } },
      ])
      .mockResolvedValueOnce([
        { id: messageId, replyTo: null },
        { id: 'reply', replyTo },
      ]);
    const mine = await repo.history(userId, chatId, { limit: 10 });
    const other = await repo.history('other', chatId, { limit: 10 });
    expect(mine).toMatchObject({ messages: [{ id: 'reply', replyTo: null }] });
    expect(other).toMatchObject({
      messages: [{ id: messageId }, { id: 'reply', replyTo }],
    });
    for (const [index, viewer] of [userId, 'other'].entries()) {
      const query = tx.message.findMany.mock.calls[index][0];
      expect(query.where.privateHides).toEqual({ none: { userId: viewer } });
      expect(query.select.replyTo.select.privateHides.where).toEqual({
        userId: viewer,
      });
    }
  });

  it('rejects renaming without current family management permission', async () => {
    const { repo, tx } = fixture();
    tx.conversation.findFirst.mockResolvedValue(null);
    await expect(repo.renameGroup(userId, chatId, 'Tên mới')).resolves.toBe(
      false,
    );
    expect(tx.conversation.update).not.toHaveBeenCalled();
  });

  it('leaves a group by deactivating only the signed-in membership', async () => {
    const { repo, tx } = fixture();
    await expect(repo.leaveGroup(userId, chatId)).resolves.toMatchObject({
      type: 'system',
      content: 'member_left',
      senderUserId: userId,
    });
    expect(tx.conversationMember.updateMany).toHaveBeenCalledWith({
      where: { id: 'membership', isActive: true },
      data: {
        isActive: false,
        removedAt: expect.any(Date),
        isGroupAdmin: false,
      },
    });
    expect(tx.message.create).toHaveBeenCalledTimes(1);
    tx.conversationMember.findFirst.mockResolvedValue(null);
    await expect(repo.leaveGroup(userId, chatId)).resolves.toBeNull();
    expect(tx.message.create).toHaveBeenCalledTimes(1);
  });

  it('records the leave event while the sender is still authorized', async () => {
    const { repo, tx } = fixture();
    let active = true;
    tx.conversationMember.updateMany.mockImplementation(() => {
      active = false;
      return Promise.resolve({ count: 1 });
    });
    tx.message.create.mockImplementation(({ data }) => {
      if (!active)
        throw new Error('Message sender is not currently authorized');
      return data;
    });

    await expect(repo.leaveGroup(userId, chatId)).resolves.toMatchObject({
      content: 'member_left',
      senderUserId: userId,
    });
    expect(active).toBe(false);
  });

  it('aborts the transaction if the membership changes before deactivation', async () => {
    const { repo, tx } = fixture();
    tx.conversationMember.updateMany.mockResolvedValue({ count: 0 });
    await expect(repo.leaveGroup(userId, chatId)).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('cannot leave a direct conversation with the group membership action', async () => {
    const { repo, tx } = fixture('direct');
    await expect(repo.leaveGroup(userId, chatId)).resolves.toBeNull();
    expect(tx.conversationMember.updateMany).not.toHaveBeenCalled();
  });

  it('stores a single add event after the new member joins', async () => {
    const { repo, tx } = fixture();
    const targetId = 'new-member';
    tx.conversation.findFirst.mockResolvedValue({ familyId: 'family' });
    tx.familyMember.findFirst.mockResolvedValue({ userId: targetId });
    tx.conversationMember.findUnique.mockResolvedValueOnce(null);
    await expect(
      repo.addGroupMember(userId, chatId, messageId),
    ).resolves.toMatchObject({
      outcome: 'added',
      message: {
        type: 'system',
        content: 'member_added',
        senderUserId: targetId,
      },
    });
    const joinedAt =
      tx.conversationMember.create.mock.calls[0][0].data.joinedAt;
    expect(tx.message.create.mock.calls[0][0].data.createdAt).toEqual(joinedAt);
    tx.conversationMember.findUnique.mockResolvedValue({ isActive: true });
    await expect(
      repo.addGroupMember(userId, chatId, messageId),
    ).resolves.toEqual({
      outcome: 'exists',
    });
    expect(tx.message.create).toHaveBeenCalledTimes(1);
  });

  it('clears only the signed-in membership and keeps the group listed', async () => {
    const { repo, tx } = fixture();
    const historyClearedAt = new Date('2026-12-03T00:00:00Z');
    tx.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ historyClearedAt }]);
    await expect(repo.clearHistory(userId, chatId)).resolves.toEqual({
      historyClearedAt,
    });
    expect(tx.$queryRaw.mock.calls[1][0].values).toEqual([
      false,
      false,
      'membership',
    ]);
    expect(tx.conversationMember.updateMany).not.toHaveBeenCalled();
    expect(tx.message.updateMany).not.toHaveBeenCalled();

    tx.conversationMember.findFirst.mockResolvedValue(null);
    await expect(repo.clearHistory(userId, chatId)).resolves.toBeNull();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('limits history, reply snapshots and pin access to the personal cutoff', async () => {
    const { repo, tx } = fixture('direct');
    const historyClearedAt = new Date('2026-12-03T00:00:00Z');
    const query = { limit: 10 };
    tx.conversationMember.findFirst.mockResolvedValue({
      joinedAt: new Date('2026-12-01T00:00:00Z'),
      historyClearedAt,
      conversation: { id: chatId, type: 'direct' },
    });
    tx.message.findMany.mockResolvedValue([
      {
        id: messageId,
        replyTo: {
          createdAt: new Date('2026-12-02T00:00:00Z'),
          content: 'cleared',
        },
      },
    ]);
    await expect(repo.history(userId, chatId, query)).resolves.toEqual({
      outcome: 'listed',
      messages: [{ id: messageId, replyTo: null }],
    });
    expect(tx.message.findMany.mock.calls[0][0].where.createdAt).toEqual({
      gte: historyClearedAt,
    });
    tx.message.findFirst.mockResolvedValue(null);
    await expect(
      repo.historyAfter(userId, chatId, messageId, 10),
    ).resolves.toEqual({
      outcome: 'anchor_not_found',
    });
    await expect(
      repo.setMessagePin(userId, chatId, messageId, true),
    ).resolves.toBe('not_found');
    expect(tx.message.findFirst.mock.calls[1][0].where.createdAt).toEqual({
      gte: historyClearedAt,
    });
  });

  it('does not allocate a fourth slot and does not reject re-pinning the same message', async () => {
    const { repo, tx } = fixture('direct');
    tx.message.findFirst.mockResolvedValue({ id: messageId });
    tx.conversationMessagePin.findMany.mockResolvedValue([
      { messageId: 'first', slot: 1 },
      { messageId: 'second', slot: 2 },
      { messageId: 'third', slot: 3 },
    ]);
    await expect(
      repo.setMessagePin(userId, chatId, messageId, true),
    ).resolves.toBe('limit');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.conversationMessagePin.create).not.toHaveBeenCalled();

    tx.conversationMessagePin.findMany.mockResolvedValue([
      { messageId, slot: 1 },
      { messageId: 'second', slot: 2 },
      { messageId: 'third', slot: 3 },
    ]);
    await expect(
      repo.setMessagePin(userId, chatId, messageId, true),
    ).resolves.toBe('ok');
    expect(tx.conversationMessagePin.create).not.toHaveBeenCalled();
  });

  it('does not modify a text sent by another user even when the chat is visible', async () => {
    const { repo, tx } = fixture();
    tx.message.findUnique.mockResolvedValue({
      id: messageId,
      conversationId: chatId,
      senderUserId: 'someone-else',
      type: 'text',
      content: 'old',
      createdAt: new Date('2026-12-02T00:00:00Z'),
      deletedAt: null,
    });
    await expect(repo.editText(userId, messageId, 'new')).resolves.toEqual({
      outcome: 'forbidden',
    });
    expect(tx.message.updateMany).not.toHaveBeenCalled();
  });

  it('never reads coordinates after a location share expires', async () => {
    const { repo, tx } = fixture();
    tx.message.findUnique.mockResolvedValue({
      id: messageId,
      conversationId: chatId,
      senderUserId: userId,
      type: 'location',
      createdAt: new Date('2026-12-02T00:00:00Z'),
      locationExpiresAt: new Date('2026-12-02T01:00:00Z'),
      deletedAt: null,
    });
    await expect(
      repo.currentSharedLocation(userId, messageId),
    ).resolves.toEqual({ active: false });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('rejects empty edits, empty preference changes and conflicting history anchors', () => {
    expect(editMessageSchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(conversationPreferenceSchema.safeParse({}).success).toBe(false);
    expect(
      conversationPreferenceSchema.safeParse({ mute: 'eightHours' }).success,
    ).toBe(true);
    expect(
      messageHistoryQuerySchema.safeParse({
        after: messageId,
        around: messageId,
      }).success,
    ).toBe(false);
    expect(chatSearchQuerySchema.safeParse({ query: '    ' }).success).toBe(
      false,
    );
  });

  it('validates the search scope and keeps the old text-only default', () => {
    expect(chatSearchQuerySchema.parse({ query: 'a' }).filter).toBe('text');
    const search = (extra: object) =>
      chatSearchQuerySchema.safeParse({ query: 'a', ...extra }).success;
    expect(
      search({
        conversationId: chatId,
        filter: 'pinned',
        since: '2026-12-01T00:00:00+07:00',
        until: '2026-12-02T00:00:00+07:00',
      }),
    ).toBe(true);
    expect(search({ conversationId: 'nope' })).toBe(false);
    const listed = (extra: object) =>
      chatSearchQuerySchema.safeParse(extra).success;
    expect(listed({ conversationId: chatId, filter: 'pinned' })).toBe(true);
    expect(
      listed({ conversationId: chatId, since: '2026-12-01T00:00:00Z' }),
    ).toBe(true);
    expect(listed({ conversationId: chatId })).toBe(false);
    expect(listed({ filter: 'pinned' })).toBe(false);
    expect(search({ filter: 'audio' })).toBe(false);
    expect(search({ since: '2026-12-01' })).toBe(false);
    expect(
      search({
        since: '2026-12-02T00:00:00Z',
        until: '2026-12-01T00:00:00Z',
      }),
    ).toBe(false);
  });

  it('lists shared items of one kind and counts them on the first page', async () => {
    const { repo, tx } = fixture('direct');
    tx.message.findMany.mockResolvedValue([]);
    tx.message.count.mockResolvedValue(4);
    const query = messageHistoryQuerySchema.parse({ type: 'image' });
    await expect(repo.history(userId, chatId, query)).resolves.toMatchObject({
      total: 4,
    });
    const where = tx.message.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ type: 'image', deletedAt: null });
    expect(tx.message.count.mock.calls[0][0].where).toEqual(where);

    const next = await repo.history(userId, chatId, query, {
      createdAt: new Date(),
      id: messageId,
    });
    expect(next).toMatchObject({ total: undefined });
    expect(tx.message.count).toHaveBeenCalledTimes(1);

    await repo.history(userId, chatId, messageHistoryQuerySchema.parse({}));
    expect(tx.message.findMany.mock.calls[2][0].where).not.toHaveProperty(
      'type',
    );
    expect(tx.message.count).toHaveBeenCalledTimes(1);

    expect(messageHistoryQuerySchema.safeParse({ type: 'text' }).success).toBe(
      false,
    );
    expect(
      messageHistoryQuerySchema.safeParse({ type: 'image', after: messageId })
        .success,
    ).toBe(false);
  });

  it.each([
    [[], 'Chia sẻ vị trí trực tiếp'],
    [
      [{ name: 'Trường học', radius: 300 }],
      'Chia sẻ vị trí trực tiếp · Trường học (Bán kính 300m)',
    ],
  ])('names the safe zone of a shared location', async (places, content) => {
    const { repo, tx } = fixture('direct');
    tx.familyMember.findFirst.mockResolvedValue({ id: 'member' });
    tx.userSetting.findUnique.mockResolvedValue({
      locationSharingEnabled: true,
    });
    tx.$queryRaw.mockResolvedValue(places);
    tx.message.findUnique.mockResolvedValue(null);
    tx.message.findFirst.mockResolvedValue(null);
    await repo
      .startLocationShare(userId, chatId, messageId, 'fingerprint')
      .catch(() => undefined);
    expect(tx.message.create.mock.calls[0][0].data).toMatchObject({
      type: 'location',
      content,
    });
  });

  it.each([
    ['every conversation', {}, false, false],
    ['one conversation', { conversationId: chatId }, true, false],
    [
      'pinned messages',
      { conversationId: chatId, filter: 'pinned' },
      true,
      true,
    ],
  ])('searches %s', async (_, extra, scoped, pinned) => {
    const { repo, tx } = fixture();
    await repo.searchMessages(
      userId,
      chatSearchQuerySchema.parse({ query: '50%', ...extra }),
    );
    const sql = tx.$queryRaw.mock.calls[0][0] as {
      text: string;
      values: unknown[];
    };
    expect(sql.values).toContain('%50\\%%');
    expect(sql.values.includes(chatId)).toBe(scoped);
    // Only a search of one conversation reaches hidden ones and is counted.
    expect(sql.text.includes('cm.hidden_at IS NULL')).toBe(!scoped);
    expect(sql.text.includes('count(*) OVER ()')).toBe(scoped);
    expect(sql.text.includes('conversation_message_pins')).toBe(pinned);
  });
});
