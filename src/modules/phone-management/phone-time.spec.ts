import { PrismaService } from '../../infrastructure/database/prisma.service';
import { PhoneManagementRepository } from './phone-management.repository';
import { PhoneTimeRepository } from './phone-time.repository';
import { phoneDay, phoneLimitStage } from './phone-time.util';
import {
  phoneTimeDecisionSchema,
  phoneTimeRequestSchema,
} from './phone-time.controller';

const NOW = new Date('2026-12-17T09:00:00Z');
const rule = {
  id: 'rule',
  familyId: 'f1',
  memberId: 'm1',
  dailyLimitMinutes: 120,
  member: { profile: { dateOfBirth: new Date('2015-01-01') } },
};
const row = {
  id: 'req',
  clientRequestId: 'key',
  userId: 'child',
  familyId: 'f1',
  memberId: 'm1',
  minutes: 15,
  status: 'pending',
  reason: null,
  day: phoneDay(NOW).date,
  expiresAt: phoneDay(NOW).end,
  createdAt: NOW,
  decidedAt: null,
  decidedBy: null,
  user: { fullName: 'Gia Bảo' },
  decider: null,
};
function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    phoneRule: {
      findMany: jest.fn().mockResolvedValue([rule]),
      findFirst: jest.fn().mockResolvedValue(rule),
    },
    phoneTimeRequest: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...row, status: 'approved', decidedAt: NOW }),
    },
    familyMember: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'parent',
          userId: 'parent',
          isHired: false,
          careScopes: [],
          family: { ownerUserId: 'parent' },
          profile: { dateOfBirth: new Date('1980-01-01') },
        },
      ]),
    },
    phoneUsageLog: { findMany: jest.fn().mockResolvedValue([]) },
    profile: {
      findMany: jest
        .fn()
        .mockImplementation((query: { where: { id: { in: string[] } } }) =>
          Promise.resolve(
            query.where.id.in.map((id) => ({
              id,
              UserSetting: null,
              Device: [],
            })),
          ),
        ),
    },
    notification: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockImplementation((v: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'notification', ...v.data }),
        ),
    },
  };
  const db = {
    ...tx,
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const phones = { hasManagerTarget: jest.fn().mockResolvedValue(true) };
  const repo = new PhoneTimeRepository(
    db as unknown as PrismaService,
    phones as unknown as PhoneManagementRepository,
  );
  return { repo, tx, phones };
}

describe('phone time workflow', () => {
  it('uses Vietnamese midnight and exactly a 15-minute warning window', () => {
    expect(phoneDay(new Date('2026-12-17T17:01:00Z')).key).toBe('2026-12-18');
    expect(phoneDay(NOW).end.toISOString()).toBe('2026-12-17T17:00:00.000Z');
    expect(phoneLimitStage(6300, 120)).toBe('near');
    expect(phoneLimitStage(6299, 120)).toBeNull();
    expect(phoneLimitStage(7200, 120)).toBe('exhausted');
    expect(phoneLimitStage(7200, null)).toBeNull();
  });
  it('does not accept an arbitrary amount or actor supplied by the client', () => {
    expect(
      phoneTimeRequestSchema.safeParse({
        clientRequestId: crypto.randomUUID(),
        minutes: 300,
        userId: 'other',
      }).success,
    ).toBe(false);
    expect(
      phoneTimeDecisionSchema.safeParse({
        approve: false,
        reason: 'x'.repeat(501),
      }).success,
    ).toBe(false);
  });
  it('stores one +15 request and a durable notification before delivery', async () => {
    const { repo, tx } = setup();
    const result = await repo.request('child', 'key', NOW);
    expect(result.request.status).toBe('pending');
    expect(tx.phoneTimeRequest.create.mock.calls[0][0].data).toMatchObject({
      minutes: 15,
      expiresAt: phoneDay(NOW).end,
    });
    expect(tx.notification.create.mock.calls[0][0].data).toMatchObject({
      recipient_user_id: 'parent',
      notification_type: 'phone_time_request',
      metadata: { requestId: 'req', memberId: 'm1' },
    });
  });
  it('reuses an idempotency key and does not send another notification', async () => {
    const { repo, tx } = setup();
    tx.phoneTimeRequest.findUnique.mockResolvedValue(row);
    await repo.request('child', 'key', NOW);
    expect(tx.phoneTimeRequest.create).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });
  it('reuses an existing pending request even if the client retries with another key', async () => {
    const { repo, tx } = setup();
    tx.phoneTimeRequest.findFirst.mockResolvedValue(row);
    await repo.request('child', 'different-key', NOW);
    expect(tx.phoneTimeRequest.create).not.toHaveBeenCalled();
  });
  it('refuses adults and members without active rules', async () => {
    const { repo, tx } = setup();
    tx.phoneRule.findMany.mockResolvedValue([
      { ...rule, member: { profile: { dateOfBirth: new Date('1980-01-01') } } },
    ]);
    await expect(repo.request('child', 'key', NOW)).rejects.toMatchObject({
      response: { error: { code: 'ACCESS_DENIED' } },
    });
    expect(tx.phoneTimeRequest.create).not.toHaveBeenCalled();
  });
  it('does not create a request without an eligible caregiver', async () => {
    const { repo, tx } = setup();
    tx.familyMember.findMany.mockResolvedValue([]);
    await expect(repo.request('child', 'key', NOW)).rejects.toMatchObject({
      response: { error: { code: 'PHONE_TIME_REQUEST_CLOSED' } },
    });
  });
  it('does not reveal requests to a stranger or an ex-caregiver', async () => {
    const { repo, tx, phones } = setup();
    tx.phoneTimeRequest.findUnique.mockResolvedValue(row);
    phones.hasManagerTarget.mockResolvedValue(false);
    await expect(repo.get('stranger', 'req', NOW)).rejects.toMatchObject({
      response: { error: { code: 'RESOURCE_NOT_FOUND' } },
    });
    await expect(
      repo.decide('stranger', 'req', true, undefined, NOW),
    ).rejects.toMatchObject({
      response: { error: { code: 'RESOURCE_NOT_FOUND' } },
    });
    expect(tx.phoneTimeRequest.updateMany).not.toHaveBeenCalled();
  });
  it('lets the child view their own request without decision permission', async () => {
    const { repo, tx } = setup();
    tx.phoneTimeRequest.findUnique.mockResolvedValue(row);
    await expect(repo.get('child', 'req', NOW)).resolves.toMatchObject({
      canDecide: false,
    });
  });
  it('blocks expired requests and duplicate decisions', async () => {
    const { repo, tx } = setup();
    tx.phoneTimeRequest.findUnique.mockResolvedValue({
      ...row,
      expiresAt: NOW,
    });
    await expect(
      repo.decide('parent', 'req', true, undefined, NOW),
    ).rejects.toMatchObject({
      response: { error: { code: 'PHONE_TIME_REQUEST_CLOSED' } },
    });
    tx.phoneTimeRequest.findUnique.mockResolvedValue(row);
    tx.phoneTimeRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      repo.decide('parent', 'req', true, undefined, NOW),
    ).rejects.toMatchObject({
      response: { error: { code: 'PHONE_TIME_REQUEST_CLOSED' } },
    });
    expect(tx.notification.create).not.toHaveBeenCalled();
  });
  it('records a refusal reason but never edits the daily rule or bedtime', async () => {
    const { repo, tx } = setup();
    tx.phoneTimeRequest.findUnique.mockResolvedValue(row);
    tx.phoneTimeRequest.findUniqueOrThrow.mockResolvedValue({
      ...row,
      status: 'rejected',
      decidedAt: NOW,
    });
    await repo.decide('parent', 'req', false, '  Đến giờ học  ', NOW);
    expect(tx.phoneTimeRequest.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'rejected',
      reason: 'Đến giờ học',
    });
    expect(tx.notification.create.mock.calls[0][0].data).toMatchObject({
      recipient_user_id: 'child',
      notification_type: 'phone_time_decided',
    });
  });
  it('adds approved minutes only to their own family, with an explicit expiry', async () => {
    const { repo, tx } = setup();
    tx.phoneTimeRequest.groupBy.mockResolvedValue([
      { memberId: 'm1', _sum: { minutes: 15 } },
    ]);
    const result = await repo.effectiveRules(
      'child',
      [rule, { ...rule, id: 'rule2', familyId: 'f2', memberId: 'm2' }],
      NOW,
    );
    expect(result.map((r) => r.extraMinutes)).toEqual([15, 0]);
    expect(result[0].dailyLimitMinutes).toBe(120);
    expect(result[0].extraExpiresAt).toEqual(phoneDay(NOW).end);
  });
  it('warns from reported usage and uses the day/stage as a stable notification source', async () => {
    const { repo, tx } = setup();
    tx.phoneUsageLog.findMany.mockResolvedValue([
      { startedAt: phoneDay(NOW).start, endedAt: NOW, durationSeconds: 6300 },
    ]);
    await repo.limitNotifications('child', 'm1', NOW);
    expect(tx.notification.create.mock.calls[0][0].data).toMatchObject({
      notification_type: 'phone_time_limit',
      related_table: 'phone_time_near:2026-12-17',
      related_id: 'm1',
    });
    tx.notification.findUnique.mockResolvedValue({ id: 'notification' });
    tx.notification.create.mockClear();
    await repo.limitNotifications('child', 'm1', NOW);
    expect(tx.notification.create).not.toHaveBeenCalled();
  });
});
