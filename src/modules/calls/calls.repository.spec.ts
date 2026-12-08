import { PrismaService } from '../../infrastructure/database/prisma.service';
import { CallsRepository } from './calls.repository';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const FAMILY = '33333333-3333-4333-8333-333333333333';
const CONVERSATION = '44444444-4444-4444-8444-444444444444';
const CALL = '55555555-5555-4555-8555-555555555555';
const REQUEST = '66666666-6666-4666-8666-666666666666';

const baseCall = (overrides: Record<string, unknown> = {}) => ({
  id: CALL,
  familyId: FAMILY,
  conversationId: CONVERSATION,
  callerUserId: A,
  calleeUserId: B,
  clientRequestId: REQUEST,
  requestFingerprint: 'a'.repeat(64),
  callType: 'voice',
  status: 'ringing',
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 45_000),
  acceptedAt: null,
  terminalAt: null,
  updatedAt: new Date(),
  caller: { id: A, fullName: 'A', avatarUrl: null },
  callee: { id: B, fullName: 'B', avatarUrl: null },
  ...overrides,
});

function serialPrisma(tx: any) {
  let tail = Promise.resolve();
  return {
    $transaction: jest.fn((work: (client: any) => unknown) => {
      const result = tail.then(() => work(tx));
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }),
  } as unknown as PrismaService;
}

describe('CallsRepository concurrency and authorization', () => {
  it('concurrent identical creation returns one created and one reused Call', async () => {
    let stored: any = null;
    const tx: any = {
      $queryRaw: jest.fn(),
      callLog: {
        findUnique: jest.fn().mockImplementation(() => Promise.resolve(stored)),
        create: jest.fn().mockImplementation(({ data }: any) => {
          stored = baseCall({
            requestFingerprint: data.requestFingerprint,
            clientRequestId: data.clientRequestId,
          });
          return Promise.resolve(stored);
        }),
      },
      conversation: {
        findFirst: jest.fn().mockResolvedValue({
          id: CONVERSATION,
          familyId: FAMILY,
          type: 'direct',
          members: [A, B].map((userId) => ({
            userId,
            profile: {
              family_members_family_members_user_idToprofiles: [
                { familyId: FAMILY },
              ],
            },
          })),
        }),
      },
    };
    const repository = new CallsRepository(serialPrisma(tx));
    const input = { clientRequestId: REQUEST, callType: 'voice' as const };
    const [one, two] = await Promise.all([
      repository.create(
        A,
        CONVERSATION,
        input,
        'a'.repeat(64),
        new Date(Date.now() + 45_000),
      ),
      repository.create(
        A,
        CONVERSATION,
        input,
        'a'.repeat(64),
        new Date(Date.now() + 45_000),
      ),
    ]);
    expect([one.outcome, two.outcome].sort()).toEqual(['created', 'reused']);
    expect(tx.callLog.create).toHaveBeenCalledTimes(1);
  });

  it('serializes accept versus cancel so exactly one legal transition wins', async () => {
    let state: any = baseCall();
    const tx: any = {
      $queryRaw: jest.fn(),
      callLog: {
        findFirst: jest
          .fn()
          .mockImplementation(() => Promise.resolve({ ...state })),
        update: jest.fn().mockImplementation(({ data }: any) => {
          state = { ...state, ...data };
          return Promise.resolve({ ...state });
        }),
      },
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: CONVERSATION }),
      },
    };
    const repository = new CallsRepository(serialPrisma(tx));
    const [accept, cancel] = await Promise.all([
      repository.transition(B, CALL, 'accept', new Date()),
      repository.transition(A, CALL, 'cancel', new Date()),
    ]);
    expect(
      [accept.outcome, cancel.outcome].filter((x) => x === 'updated'),
    ).toHaveLength(1);
    expect(state.status).toBe('accepted');
    expect(tx.callLog.update).toHaveBeenCalledTimes(1);
  });

  it('serializes timeout versus accept so accepted and missed cannot both win', async () => {
    let state: any = baseCall({
      expiresAt: new Date('2030-01-01T00:00:45.000Z'),
    });
    const tx: any = {
      $queryRaw: jest.fn(),
      callLog: {
        findFirst: jest
          .fn()
          .mockImplementation(() => Promise.resolve({ ...state })),
        update: jest.fn().mockImplementation(({ data }: any) => {
          state = { ...state, ...data };
          return Promise.resolve({ ...state });
        }),
        updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
          if (
            state.status !== where.status ||
            state.expiresAt > where.expiresAt.lte
          ) {
            return Promise.resolve({ count: 0 });
          }
          state = { ...state, ...data };
          return Promise.resolve({ count: 1 });
        }),
        findUnique: jest
          .fn()
          .mockImplementation(() => Promise.resolve({ ...state })),
      },
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: CONVERSATION }),
      },
    };
    const prisma: any = serialPrisma(tx);
    prisma.callLog = {
      findMany: jest.fn().mockResolvedValue([{ id: CALL }]),
    };
    const repository = new CallsRepository(prisma as PrismaService);
    const acceptAt = new Date('2030-01-01T00:00:44.999Z');
    const sweepAt = new Date('2030-01-01T00:00:45.000Z');
    const [accepted, missed] = await Promise.all([
      repository.transition(B, CALL, 'accept', acceptAt),
      repository.expireDue(sweepAt, 50),
    ]);
    expect(accepted.outcome).toBe('updated');
    expect(missed).toEqual([]);
    expect(state.status).toBe('accepted');
    expect(state.acceptedAt).toEqual(acceptAt);
    expect(state.terminalAt).toBeNull();
  });

  it('requires current family/conversation eligibility for new signaling', async () => {
    const prisma: any = {
      callLog: {
        findFirst: jest
          .fn()
          .mockResolvedValue(baseCall({ status: 'accepted' })),
      },
      conversation: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const repository = new CallsRepository(prisma as PrismaService);
    await expect(
      repository.authorizeSignal(B, CALL, 'answer'),
    ).resolves.toBeNull();
  });

  it('allows renegotiation offer/answer from either participant once accepted', async () => {
    const prisma: any = {
      callLog: {
        findFirst: jest
          .fn()
          .mockResolvedValue(baseCall({ status: 'accepted' })),
      },
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: CONVERSATION }),
      },
    };
    const repository = new CallsRepository(prisma as PrismaService);
    await expect(
      repository.authorizeSignal(B, CALL, 'offer'),
    ).resolves.toMatchObject({ targetUserId: A });
    await expect(
      repository.authorizeSignal(A, CALL, 'answer'),
    ).resolves.toMatchObject({ targetUserId: B });
    await expect(
      repository.authorizeSignal(A, CALL, 'media_state'),
    ).resolves.toMatchObject({ targetUserId: B });
  });

  it('relays camera state only once the call is accepted', async () => {
    const prisma: any = {
      callLog: {
        findFirst: jest.fn().mockResolvedValue(baseCall({ status: 'ringing' })),
      },
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: CONVERSATION }),
      },
    };
    const repository = new CallsRepository(prisma as PrismaService);
    await expect(
      repository.authorizeSignal(A, CALL, 'media_state'),
    ).resolves.toBeNull();
  });

  describe('markDelivered', () => {
    const prismaWith = (row: unknown, count = 1) => {
      const delivered = { ...(row as object), deliveredAt: new Date() };
      return {
        callLog: {
          findFirst: jest.fn().mockResolvedValue(row),
          updateMany: jest.fn().mockResolvedValue({ count }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(delivered),
        },
      };
    };

    it('sets deliveredAt once, only while the Call rings', async () => {
      const prisma = prismaWith(baseCall());
      const repository = new CallsRepository(prisma as any);
      const now = new Date();
      await expect(
        repository.markDelivered(B, CALL, now),
      ).resolves.toMatchObject({ outcome: 'updated' });
      expect(prisma.callLog.updateMany).toHaveBeenCalledWith({
        where: { id: CALL, status: 'ringing', deliveredAt: null },
        data: { deliveredAt: now, updatedAt: now },
      });
    });

    it('lets only the callee acknowledge', async () => {
      const prisma = prismaWith(baseCall());
      const repository = new CallsRepository(prisma as any);
      await expect(
        repository.markDelivered(A, CALL, new Date()),
      ).resolves.toEqual({ outcome: 'forbidden' });
      expect(prisma.callLog.updateMany).not.toHaveBeenCalled();
    });

    it('leaves an answered or already delivered Call unchanged', async () => {
      for (const row of [
        baseCall({ status: 'accepted' }),
        baseCall({ deliveredAt: new Date() }),
      ]) {
        const prisma = prismaWith(row);
        const repository = new CallsRepository(prisma as any);
        await expect(
          repository.markDelivered(B, CALL, new Date()),
        ).resolves.toMatchObject({ outcome: 'unchanged' });
        expect(prisma.callLog.updateMany).not.toHaveBeenCalled();
      }
    });

    it('hides a Call the user is not part of', async () => {
      const prisma = prismaWith(null);
      const repository = new CallsRepository(prisma as any);
      await expect(
        repository.markDelivered(B, CALL, new Date()),
      ).resolves.toEqual({ outcome: 'not_found' });
    });
  });

  it('keeps history authorization bound to durable caller/callee provenance', async () => {
    const prisma: any = {
      callLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const repository = new CallsRepository(prisma as PrismaService);
    await repository.listOwned(A, { limit: 30 });
    expect(prisma.callLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ callerUserId: A }, { calleeUserId: A }],
        }),
      }),
    );
  });

  it('creates one call message with duration_seconds on ended and skips duplicates', async () => {
    const acceptedAt = new Date('2030-01-01T00:00:00Z');
    const endedAt = new Date('2030-01-01T00:02:05Z');
    let state: any = baseCall({ status: 'accepted', acceptedAt });
    let createdMsg: any = null;
    const tx: any = {
      $queryRaw: jest.fn(),
      callLog: {
        findFirst: jest
          .fn()
          .mockImplementation(() => Promise.resolve({ ...state })),
        update: jest.fn().mockImplementation(({ data }: any) => {
          state = { ...state, ...data };
          return Promise.resolve({ ...state });
        }),
      },
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: CONVERSATION }),
        update: jest.fn().mockResolvedValue({ id: CONVERSATION }),
      },
      message: {
        findUnique: jest
          .fn()
          .mockImplementation(() => Promise.resolve(createdMsg)),
        create: jest.fn().mockImplementation(({ data }: any) => {
          createdMsg = {
            id: 'msg-call-1',
            ...data,
            createdAt: endedAt,
            sender: state.caller,
            callLog: {
              id: CALL,
              callType: state.callType,
              status: state.status,
              durationSeconds: state.durationSeconds,
            },
          };
          return Promise.resolve(createdMsg);
        }),
      },
    };
    const repository = new CallsRepository(serialPrisma(tx));
    const first = await repository.transition(A, CALL, 'end', endedAt);
    expect(first.outcome).toBe('updated');
    expect(state.durationSeconds).toBe(125);
    expect(tx.message.create).toHaveBeenCalledTimes(1);
    expect(tx.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'call',
          callLogId: CALL,
          content: 'Cuộc gọi thoại · 2 phút 05 giây',
        }),
      }),
    );

    // Repeating end is a no-op and never creates a second call message.
    const second = await repository.transition(A, CALL, 'end', endedAt);
    expect(second.outcome).toBe('unchanged');
    expect(tx.message.create).toHaveBeenCalledTimes(1);
  });

  it('creates one missed call message during expireDue', async () => {
    const now = new Date('2030-01-01T00:01:00Z');
    let state: any = baseCall({
      expiresAt: new Date('2030-01-01T00:00:45Z'),
    });
    const tx: any = {
      $queryRaw: jest.fn(),
      callLog: {
        updateMany: jest.fn().mockImplementation(({ data }: any) => {
          state = { ...state, ...data };
          return Promise.resolve({ count: 1 });
        }),
        findUnique: jest
          .fn()
          .mockImplementation(() => Promise.resolve({ ...state })),
      },
      conversation: {
        update: jest.fn().mockResolvedValue({ id: CONVERSATION }),
      },
      message: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }: any) =>
          Promise.resolve({
            id: 'msg-missed-1',
            ...data,
            createdAt: now,
            sender: state.caller,
            callLog: {
              id: CALL,
              callType: state.callType,
              status: 'missed',
              durationSeconds: null,
            },
          }),
        ),
      },
    };
    const prisma: any = serialPrisma(tx);
    prisma.callLog = {
      findMany: jest.fn().mockResolvedValue([{ id: CALL }]),
    };
    const repository = new CallsRepository(prisma as PrismaService);
    const expired = await repository.expireDue(now, 50);
    expect(expired).toHaveLength(1);
    expect(expired[0].callMessage?.id).toBe('msg-missed-1');
    expect(tx.message.create).toHaveBeenCalledTimes(1);
  });
});
