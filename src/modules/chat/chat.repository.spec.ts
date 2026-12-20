import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { ChatRepository } from './chat.repository';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const FAMILY = '33333333-3333-4333-8333-333333333333';
const MEMBER = '44444444-4444-4444-8444-444444444444';
const CONVERSATION = '55555555-5555-4555-8555-555555555555';
const CLIENT = '66666666-6666-4666-8666-666666666666';

describe('ChatRepository authorization and concurrency controls', () => {
  it('serializes canonical direct get-or-create under an advisory lock', async () => {
    const tx: any = {
      familyMember: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'actor', userId: A })
          .mockResolvedValueOnce({ id: MEMBER, userId: B }),
      },
      $queryRaw: jest.fn(),
      conversation: {
        findUnique: jest.fn().mockResolvedValue({ id: CONVERSATION }),
        create: jest.fn(),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((work: (client: any) => unknown) => work(tx)),
    };
    const repository = new ChatRepository(prisma as PrismaService);
    await expect(
      repository.getOrCreateDirect(A, FAMILY, MEMBER),
    ).resolves.toEqual({
      outcome: 'existing',
      conversationId: CONVERSATION,
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.conversation.findUnique).toHaveBeenCalledWith({
      where: {
        familyId_directKey: { familyId: FAMILY, directKey: `${A}:${B}` },
      },
      select: { id: true },
    });
    expect(prisma.$transaction.mock.calls[0][1]).toMatchObject({
      isolationLevel: 'Serializable',
    });
  });

  it('syncs only messages after a visible anchor, oldest first', async () => {
    const joinedAt = new Date('2026-01-01T00:00:00.000Z');
    const anchorAt = new Date('2026-02-01T00:00:00.000Z');
    const prisma: any = {
      conversationMember: {
        findFirst: jest.fn().mockResolvedValue({ id: 'm', joinedAt }),
      },
      message: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: CLIENT, createdAt: anchorAt })
          .mockResolvedValueOnce(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const repository = new ChatRepository(prisma as PrismaService);
    await expect(
      repository.historyAfter(A, CONVERSATION, CLIENT, 30),
    ).resolves.toEqual({ outcome: 'listed', messages: [] });
    expect(prisma.message.findFirst).toHaveBeenCalledWith({
      where: {
        id: CLIENT,
        conversationId: CONVERSATION,
        privateHides: { none: { userId: A } },
        createdAt: { gte: joinedAt },
      },
      select: { id: true, createdAt: true },
    });
    expect(prisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId: CONVERSATION,
          privateHides: { none: { userId: A } },
          createdAt: { gte: joinedAt },
          OR: [
            { createdAt: { gt: anchorAt } },
            { createdAt: anchorAt, id: { gt: CLIENT } },
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 31,
      }),
    );
    await expect(
      repository.historyAfter(A, CONVERSATION, CLIENT, 30),
    ).resolves.toEqual({ outcome: 'anchor_not_found' });
  });

  it('rechecks current accepted active-family access on history reads', async () => {
    const prisma: any = {
      conversationMember: { findFirst: jest.fn().mockResolvedValue(null) },
      message: { findMany: jest.fn() },
    };
    const repository = new ChatRepository(prisma as PrismaService);
    await expect(
      repository.history(A, CONVERSATION, { limit: 30 }),
    ).resolves.toEqual({ outcome: 'forbidden' });
    expect(prisma.conversationMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          conversationId: CONVERSATION,
          userId: A,
          isActive: true,
          conversation: {
            family: {
              status: 'active',
              members: { some: { userId: A, status: 'accepted' } },
            },
          },
        }),
      }),
    );
    expect(prisma.message.findMany).not.toHaveBeenCalled();
  });

  it('uses one set-based unread query for a conversation page', async () => {
    const prisma: any = {
      conversationMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(),
    };
    const repository = new ChatRepository(prisma as PrismaService);
    await expect(repository.listVisible(A, { limit: 30 })).resolves.toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.conversationMember.findMany).toHaveBeenCalledTimes(1);
  });

  describe('sendMessage', () => {
    const row = {
      id: CLIENT,
      conversationId: CONVERSATION,
      senderUserId: A,
      type: 'text',
      content: 'safe',
      createdAt: new Date(),
      sender: { id: A, fullName: 'A', avatarUrl: null },
    };
    const dto = { clientMessageId: CLIENT, content: 'safe' };

    function setup(existing: unknown = null) {
      const prisma: any = {
        conversationMember: {
          findFirst: jest.fn().mockResolvedValue({
            joinedAt: new Date(0),
            conversation: { familyId: FAMILY },
          }),
          findMany: jest.fn().mockResolvedValue([{ userId: A }, { userId: B }]),
        },
        message: {
          findUnique: jest.fn().mockResolvedValue(existing),
          create: jest.fn().mockResolvedValue(row),
        },
        conversation: { update: jest.fn() },
        $transaction: jest.fn((work: (tx: PrismaService) => Promise<unknown>) =>
          work(prisma),
        ),
      };
      return {
        prisma,
        repository: new ChatRepository(prisma as PrismaService),
      };
    }

    it('commits message, notification work and conversation together', async () => {
      const { prisma, repository } = setup();
      await expect(
        repository.sendMessage(A, CONVERSATION, dto, 'fp'),
      ).resolves.toEqual({
        outcome: 'created',
        message: row,
        recipientUserIds: [A, B],
      });
      expect(prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ isolationLevel: 'Serializable' }),
      );
      expect(
        prisma.message.create.mock.calls[0][0].data.notificationDueAt,
      ).toBeInstanceOf(Date);
      expect(prisma.conversation.update).toHaveBeenCalledWith({
        where: { id: CONVERSATION },
        data: {
          updatedAt: row.createdAt,
          members: {
            updateMany: {
              where: { hiddenAt: { lt: row.createdAt } },
              data: { hiddenAt: null },
            },
          },
        },
      });
      expect(prisma.conversationMember.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            conversationId: CONVERSATION,
            isActive: true,
            profile: {
              family_members_family_members_user_idToprofiles: {
                some: {
                  familyId: FAMILY,
                  status: 'accepted',
                  family: { status: 'active' },
                },
              },
            },
          }),
        }),
      );
    });

    it('rejects a sender without current access before writing', async () => {
      const { prisma, repository } = setup();
      prisma.conversationMember.findFirst.mockResolvedValue(null);
      await expect(
        repository.sendMessage(A, CONVERSATION, dto, 'fp'),
      ).resolves.toEqual({ outcome: 'forbidden' });
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('reuses or conflicts on an existing clientMessageId', async () => {
      const { repository } = setup({ ...row, requestFingerprint: 'fp' });
      await expect(
        repository.sendMessage(A, CONVERSATION, dto, 'fp'),
      ).resolves.toMatchObject({ outcome: 'reused' });
      await expect(
        repository.sendMessage(A, CONVERSATION, dto, 'other'),
      ).resolves.toEqual({ outcome: 'conflict' });
    });

    it('treats a unique-constraint race as an idempotent reuse', async () => {
      const { prisma, repository } = setup();
      prisma.message.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      prisma.message.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...row, requestFingerprint: 'fp' });
      await expect(
        repository.sendMessage(A, CONVERSATION, dto, 'fp'),
      ).resolves.toMatchObject({ outcome: 'reused' });
      expect(prisma.conversation.update).not.toHaveBeenCalled();
    });
  });

  it('hides messages from before joining from replies and reactions', async () => {
    const joinedAt = new Date('2030-01-01T00:00:00Z');
    const prisma: any = {
      conversationMember: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'cm-1',
          joinedAt,
          conversation: { id: CONVERSATION, familyId: FAMILY },
        }),
      },
      message: {
        findUnique: jest.fn().mockResolvedValue({
          id: CLIENT,
          conversationId: CONVERSATION,
          deletedAt: null,
          createdAt: new Date('2029-12-31T00:00:00Z'),
        }),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      messageReaction: { upsert: jest.fn() },
    };
    const repository = new ChatRepository(prisma as PrismaService);

    await expect(repository.setReaction(A, CLIENT, '👍')).resolves.toEqual({
      outcome: 'not_found',
    });
    expect(prisma.messageReaction.upsert).not.toHaveBeenCalled();

    prisma.$transaction = jest.fn(
      (work: (tx: PrismaService) => Promise<unknown>) => work(prisma),
    );
    prisma.message.findUnique.mockResolvedValue(null);
    await expect(
      repository.sendMessage(
        A,
        CONVERSATION,
        { clientMessageId: CLIENT, content: 'hi', replyToMessageId: MEMBER },
        'fp',
      ),
    ).resolves.toEqual({ outcome: 'invalid_reply' });
    expect(prisma.message.findFirst).toHaveBeenCalledWith({
      where: {
        id: MEMBER,
        conversationId: CONVERSATION,
        privateHides: { none: { userId: A } },
        createdAt: { gte: joinedAt },
        deletedAt: null,
        type: { not: 'system' },
      },
      select: { id: true },
    });
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it('counts unread messages excluding non-missed call messages', async () => {
    const prisma: any = {
      conversationMember: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'cm-1',
          joinedAt: new Date('2030-01-01T00:00:00Z'),
          lastReadMessageId: null,
          lastReadMessageCreatedAt: null,
          conversation: { id: CONVERSATION, familyId: FAMILY },
        }),
      },
      message: { count: jest.fn().mockResolvedValue(1) },
    };
    const repository = new ChatRepository(prisma as PrismaService);
    await expect(repository.unreadCount(A, CONVERSATION)).resolves.toBe(1);
    expect(prisma.message.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        deletedAt: null,
        AND: expect.arrayContaining([
          {
            OR: [{ type: { not: 'call' } }, { callLog: { status: 'missed' } }],
          },
        ]),
      }),
    });
  });

  it('advances delivery cursor monotonically and ignores older messages', async () => {
    const t1 = new Date('2030-01-01T00:00:00Z');
    const t2 = new Date('2030-01-01T00:01:00Z');
    const tx: any = {
      $queryRaw: jest.fn(),
      conversationMember: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'cm-1',
          joinedAt: new Date('2029-01-01T00:00:00Z'),
          lastDeliveredMessageId: CLIENT,
          lastDeliveredMessageCreatedAt: t2,
          conversation: { id: CONVERSATION, familyId: FAMILY },
        }),
        update: jest.fn().mockResolvedValue({
          lastDeliveredMessageId: MEMBER,
        }),
      },
      message: {
        findFirst: jest.fn().mockResolvedValue({ id: A, createdAt: t1 }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((work: (client: any) => unknown) => work(tx)),
    };
    const repository = new ChatRepository(prisma as PrismaService);

    await expect(repository.markDelivered(A, CONVERSATION, A)).resolves.toEqual(
      { outcome: 'unchanged', lastDeliveredMessageId: CLIENT },
    );
    expect(tx.conversationMember.update).not.toHaveBeenCalled();

    tx.message.findFirst.mockResolvedValue({
      id: MEMBER,
      createdAt: new Date('2030-01-01T00:02:00Z'),
    });
    await expect(
      repository.markDelivered(A, CONVERSATION, MEMBER),
    ).resolves.toEqual({ outcome: 'updated', lastDeliveredMessageId: MEMBER });
    expect(tx.conversationMember.update).toHaveBeenCalledTimes(1);
  });

  it('unsend returns the media path for removal only when no live message still references it', async () => {
    const mediaPath = `${CONVERSATION}/${A}/x.jpg`;
    const prisma: any = {
      message: {
        findUnique: jest.fn().mockResolvedValue({
          id: CLIENT,
          conversationId: CONVERSATION,
          senderUserId: A,
          mediaUrl: mediaPath,
          deletedAt: null,
        }),
        update: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
      notification: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      conversationMember: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'cm-1',
          conversation: { id: CONVERSATION, familyId: FAMILY },
        }),
        findMany: jest.fn().mockResolvedValue([{ userId: A }]),
      },
      $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
    };
    const repository = new ChatRepository(prisma as PrismaService);

    await expect(repository.unsendMessage(A, CLIENT)).resolves.toMatchObject({
      outcome: 'deleted',
      mediaPath,
    });
    // The text is erased in the message and its push record, atomically.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.message.update).toHaveBeenCalledWith({
      where: { id: CLIENT },
      data: {
        deletedAt: expect.any(Date),
        content: 'Tin nhắn đã được thu hồi',
      },
    });
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: {
        notification_type: 'message',
        related_table: 'message',
        related_id: CLIENT,
      },
      data: { message: 'Tin nhắn đã được thu hồi' },
    });
    expect(prisma.message.count).toHaveBeenCalledWith({
      where: { mediaUrl: mediaPath, deletedAt: null },
    });

    prisma.message.count.mockResolvedValue(1);
    await expect(repository.unsendMessage(A, CLIENT)).resolves.toMatchObject({
      outcome: 'deleted',
      mediaPath: null,
    });
  });
});
