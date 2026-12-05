import { Prisma } from '../../generated/prisma/client';
import { loadAlertTargets } from './sos-alerts.repository';

const USER = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-12-04T03:00:00.000Z');
const born = (age: number) => new Date(Date.UTC(2026 - age, 0, 1));
let nextPhone = 940000000;

function member(
  userId: string,
  options: {
    phone?: string | null;
    age?: number | null;
    name?: string;
  } = {},
) {
  return {
    userId,
    displayName: null,
    acceptedAt: now,
    profile: {
      fullName: options.name ?? userId,
      phoneNumber:
        options.phone === undefined ? `+84${nextPhone++}` : options.phone,
      dateOfBirth: options.age === null ? null : born(options.age ?? 30),
    },
  };
}

function db(input: {
  contacts?: unknown[];
  memberships?: unknown[];
  members?: unknown[];
  managers?: string[];
}) {
  return {
    sosContact: { findMany: jest.fn().mockResolvedValue(input.contacts ?? []) },
    familyMember: {
      findMany: jest
        .fn()
        // memberships of the user, then members of their families
        .mockResolvedValueOnce(
          input.memberships ?? [{ id: 'm-self', familyId: 'f-1' }],
        )
        .mockResolvedValueOnce(
          // managers lookup (findCareManagerUserIds)
          (input.managers ?? []).map((userId) => ({
            userId,
            isHired: false,
            careScopes: [],
            family: { ownerUserId: 'owner' },
          })),
        )
        .mockResolvedValueOnce(input.members ?? []),
    },
  } as unknown as Prisma.TransactionClient;
}

describe('loadAlertTargets', () => {
  it('puts SOS contacts first by priority, then family, dropping duplicate numbers', async () => {
    const targets = await loadAlertTargets(
      db({
        contacts: [
          {
            id: 'c-1',
            contactName: 'Con trai',
            phone: '84911111111',
            priority: 1,
            contactUserId: 'u-son',
          },
          {
            id: 'c-2',
            contactName: 'Hàng xóm',
            phone: '+84922222222',
            priority: 2,
            contactUserId: null,
          },
        ],
        members: [
          member('u-son', { phone: '+84911111111' }),
          member('u-dup', { phone: '0922222222' }),
          member('u-wife', { phone: '+84933333333' }),
        ],
      }),
      USER,
      now,
    );
    expect(targets.map((item) => [item.kind, item.phone])).toEqual([
      ['sos_contact', '+84911111111'],
      ['sos_contact', '+84922222222'],
      ['family_member', '+84933333333'],
    ]);
    expect(targets[0]).toMatchObject({ call: true, sms: true, priority: 1 });
    expect(targets[2]).toMatchObject({ call: false, sms: true, age: 30 });
    expect(targets[2]).not.toHaveProperty('dateOfBirth');
  });

  it('keeps at most 5 adults aged 18–60, managers first and unknown ages last', async () => {
    const targets = await loadAlertTargets(
      db({
        managers: ['u-manager'],
        members: [
          member('u-child', { age: 12 }),
          member('u-grandpa', { age: 75 }),
          member('u-unknown', { age: null }),
          member('u-a', { age: 18 }),
          member('u-b', { age: 60 }),
          member('u-nophone', { phone: null }),
          member('u-c'),
          member('u-d'),
          member('u-manager', { age: 45 }),
          member('u-e'),
        ],
      }),
      USER,
      now,
    );
    expect(targets.map((item) => item.userId)).toEqual([
      'u-manager',
      'u-a',
      'u-b',
      'u-c',
      'u-d',
    ]);
    expect(targets[0].canManage).toBe(true);
  });

  it('places a member without a birth date after those with one', async () => {
    const targets = await loadAlertTargets(
      db({
        members: [member('u-unknown', { age: null }), member('u-known')],
      }),
      USER,
      now,
    );
    expect(targets.map((item) => item.userId)).toEqual([
      'u-known',
      'u-unknown',
    ]);
  });

  it('returns only contacts when the user has no family', async () => {
    const targets = await loadAlertTargets(
      db({
        memberships: [],
        contacts: [
          {
            id: 'c-1',
            contactName: 'Bạn',
            phone: '+84911111111',
            priority: 1,
            contactUserId: null,
          },
        ],
      }),
      USER,
      now,
    );
    expect(targets).toHaveLength(1);
  });
});
