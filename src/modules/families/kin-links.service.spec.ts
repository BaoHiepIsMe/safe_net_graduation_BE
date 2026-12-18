import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kinLinkBodySchema } from './dto/kin-link.dto';
import { FamilyAccessService } from './family-access.service';
import { KinLinkRow, KinLinksRepository } from './kin-links.repository';
import { KinLinksService } from './kin-links.service';
import { suggestFromLabels } from './kinship/kin-link.suggestions';
import { checkLinkSet, normalizeDirection } from './kinship/kin-link.rules';

const FAMILY = '00000000-0000-4000-8000-000000000001';
// Member ids sort in this order: A < B < C < D < E < H < K.
const A = '10000000-0000-4000-8000-00000000000a';
const B = '10000000-0000-4000-8000-00000000000b';
const C = '10000000-0000-4000-8000-00000000000c';
const D = '10000000-0000-4000-8000-00000000000d';
const E = '10000000-0000-4000-8000-00000000000e';
const HIRED = '10000000-0000-4000-8000-0000000000f1';
const KID = '10000000-0000-4000-8000-0000000000f2';

const ADULT = new Date('1980-01-01');
// An invited person: a membership row exists, not accepted yet.
const NEW = '10000000-0000-4000-8000-0000000000f3';
const MINOR = new Date('2015-01-01');

interface Person {
  id: string;
  userId: string;
  gender: string | null;
  dob: Date;
  admin?: boolean;
  hired?: boolean;
  label?: string;
}

const people: Person[] = [
  {
    id: A,
    userId: 'u-a',
    gender: 'male',
    dob: new Date('1950-01-01'),
    admin: true,
  },
  { id: B, userId: 'u-b', gender: 'female', dob: new Date('1952-01-01') },
  { id: C, userId: 'u-c', gender: 'male', dob: new Date('1975-01-01') },
  { id: D, userId: 'u-d', gender: 'female', dob: new Date('1978-01-01') },
  { id: E, userId: 'u-e', gender: 'male', dob: ADULT },
  { id: HIRED, userId: 'u-h', gender: 'female', dob: ADULT, hired: true },
  { id: KID, userId: 'u-k', gender: 'male', dob: MINOR },
];

const invitees: Person[] = [
  { id: NEW, userId: 'u-new', gender: 'male', dob: new Date('1985-01-01') },
];

/** A mock that answers asynchronously, like the real repository. */
const later = <A extends unknown[], T>(fn: (...args: A) => T) =>
  jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));

/** An in-memory `family_kin_links` with the same per-pair rules. */
function setup() {
  let rows: KinLinkRow[] = [];
  let seq = 0;
  const pair = (r: { fromMemberId: string; toMemberId: string }) =>
    [r.fromMemberId, r.toMemberId].sort().join('|');
  const insert = (row: KinLinkRow) => {
    if (
      rows.some(
        (r) =>
          r.status === row.status &&
          r.status !== 'replaced' &&
          pair(r) === pair(row),
      )
    ) {
      throw new Error('unique violation');
    }
    rows.push(row);
    return row;
  };
  const repository = {
    listLinks: later(() => rows.filter((r) => r.status !== 'replaced')),
    findLink: later(
      (_f: string, id: string) => rows.find((r) => r.id === id) ?? null,
    ),
    listKinMembers: later(() =>
      people.map((p) => ({
        id: p.id,
        userId: p.userId,
        isHired: Boolean(p.hired),
        canManageCare: Boolean(p.admin),
        familyLabel: p.label ?? null,
        displayName: null,
        profile: {
          gender: p.gender,
          dateOfBirth: p.dob,
          fullName: `Name ${p.userId}`,
        },
      })),
    ),
    createLink: later(
      (
        familyId: string,
        actor: string,
        link: any,
        options: { confirmed: boolean; replacesLinkId?: string | null },
      ) =>
        insert({
          id: `link-${++seq}`,
          familyId,
          ...link,
          status: options.confirmed ? 'confirmed' : 'pending',
          replacesLinkId: options.replacesLinkId ?? null,
          createdBy: actor,
          confirmedBy: options.confirmed ? actor : null,
          createdAt: new Date(),
          confirmedAt: options.confirmed ? new Date() : null,
        }),
    ),
    confirmLink: later((link: KinLinkRow, actor: string) => {
      if (link.kind === 'removal') {
        rows = rows.filter(
          (r) =>
            r.id !== link.replacesLinkId &&
            r.replacesLinkId !== link.replacesLinkId,
        );
        return null;
      }
      if (link.replacesLinkId) {
        rows.find((r) => r.id === link.replacesLinkId)!.status = 'replaced';
      }
      const row = rows.find((r) => r.id === link.id)!;
      Object.assign(row, { status: 'confirmed', confirmedBy: actor });
      return row;
    }),
    replaceNow: later(
      (familyId: string, oldId: string, actor: string, link: any) => {
        rows.find((r) => r.id === oldId)!.status = 'replaced';
        return insert({
          id: `link-${++seq}`,
          familyId,
          ...link,
          status: 'confirmed',
          replacesLinkId: oldId,
          createdBy: actor,
          confirmedBy: actor,
          createdAt: new Date(),
          confirmedAt: new Date(),
        });
      },
    ),
    deleteLink: later((id: string) => {
      rows = rows.filter((r) => r.id !== id);
    }),
    findMember: later((_f: string, id: string) => {
      const p = [...people, ...invitees].find((x) => x.id === id);
      return p
        ? {
            id: p.id,
            userId: p.userId,
            status: 'pending',
            isHired: false,
            profile: { gender: p.gender, dateOfBirth: p.dob },
          }
        : null;
    }),
    listPendingFor: later((id: string) =>
      rows.filter(
        (r) =>
          r.status === 'pending' &&
          (r.fromMemberId === id || r.toMemberId === id),
      ),
    ),
    deletePendingFor: later((id: string) => {
      rows = rows.filter(
        (r) =>
          !(
            r.status === 'pending' &&
            (r.fromMemberId === id || r.toMemberId === id)
          ),
      );
    }),
  };
  const access = {
    requireAcceptedMember: later((userId: string) => {
      const p = people.find((x) => x.userId === userId)!;
      return {
        id: p.id,
        userId,
        canManageCare: Boolean(p.admin),
        isHired: Boolean(p.hired),
        family: { ownerUserId: 'u-a' },
        profile: { dateOfBirth: p.dob },
      };
    }),
  };
  const notifications = { notifyFamilyEvent: jest.fn() };
  const service = new KinLinksService(
    repository as unknown as KinLinksRepository,
    access as unknown as FamilyAccessService,
    notifications as never,
  );
  return { service, repository, notifications, rows: () => rows };
}

const parent = (from: string, to: string, variant?: 'birth' | 'step') => ({
  fromMemberId: from,
  toMemberId: to,
  kind: 'parent' as const,
  ...(variant ? { variant } : {}),
});

const errorCode = (code: string) => ({
  response: { error: { code } },
});

describe('KinLinksService', () => {
  it('an admin link is in force at once; a member proposal waits', async () => {
    const { service } = setup();
    await expect(
      service.create('u-a', FAMILY, parent(C, E)),
    ).resolves.toMatchObject({ status: 'confirmed', variant: 'birth' });
    await expect(
      service.create('u-c', FAMILY, {
        fromMemberId: D,
        toMemberId: C,
        kind: 'spouse',
      }),
    ).resolves.toMatchObject({
      status: 'pending',
      // Two-way kinds are stored smaller id first.
      fromMemberId: C,
      toMemberId: D,
      spouseStatus: 'current',
    });
  });

  it('a member may only propose links about themselves', async () => {
    const { service } = setup();
    await expect(
      service.create('u-c', FAMILY, parent(A, B)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_ACCESS_DENIED'));
  });

  it('children and hired caregivers do not create links', async () => {
    const { service } = setup();
    await expect(
      service.create('u-k', FAMILY, parent(C, KID)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_ACCESS_DENIED'));
    await expect(
      service.create('u-h', FAMILY, parent(HIRED, E)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_ACCESS_DENIED'));
  });

  it('hired caregivers are not on the tree, even for an admin', async () => {
    const { service } = setup();
    await expect(
      service.create('u-a', FAMILY, parent(HIRED, E)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_INVALID'));
  });

  it('one link per pair, in either direction', async () => {
    const { service } = setup();
    await service.create('u-a', FAMILY, parent(C, E));
    await expect(
      service.create('u-a', FAMILY, parent(E, C)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_PAIR_TAKEN'));
    await expect(
      service.create('u-a', FAMILY, {
        fromMemberId: E,
        toMemberId: C,
        kind: 'sibling',
      }),
    ).rejects.toMatchObject(errorCode('KIN_LINK_PAIR_TAKEN'));
  });

  it('at most two birth parents, but a step parent is fine', async () => {
    const { service } = setup();
    await service.create('u-a', FAMILY, parent(A, E));
    await service.create('u-a', FAMILY, parent(B, E));
    await expect(
      service.create('u-a', FAMILY, parent(C, E)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_TOO_MANY_PARENTS'));
    await expect(
      service.create('u-a', FAMILY, parent(D, E, 'step')),
    ).resolves.toMatchObject({ status: 'confirmed', variant: 'step' });
  });

  it('nobody becomes their own ancestor', async () => {
    const { service } = setup();
    await service.create('u-a', FAMILY, parent(A, C));
    await service.create('u-a', FAMILY, parent(C, E));
    await expect(
      service.create('u-a', FAMILY, parent(E, A)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_ANCESTOR_CYCLE'));
  });

  it('the order of siblings cannot go round in a circle', async () => {
    const { service } = setup();
    const sib = (x: string, y: string, older: string) => ({
      fromMemberId: x,
      toMemberId: y,
      kind: 'sibling' as const,
      olderMemberId: older,
    });
    await service.create('u-a', FAMILY, sib(C, D, C));
    await service.create('u-a', FAMILY, sib(D, E, D));
    await expect(
      service.create('u-a', FAMILY, sib(C, E, E)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_SIBLING_ORDER_CYCLE'));
  });

  it('pending links are seen by the pair, the proposer and admins only', async () => {
    const { service } = setup();
    await service.create('u-c', FAMILY, {
      fromMemberId: C,
      toMemberId: D,
      kind: 'spouse',
    });
    await service.create('u-a', FAMILY, parent(A, C));
    const seenBy = async (user: string) =>
      (await service.list(user, FAMILY)).map((l) => l.status).sort();
    expect(await seenBy('u-c')).toEqual(['confirmed', 'pending']);
    expect(await seenBy('u-d')).toEqual(['confirmed', 'pending']);
    expect(await seenBy('u-a')).toEqual(['confirmed', 'pending']);
    expect(await seenBy('u-e')).toEqual(['confirmed']);
  });

  it('the other person confirms; the proposer cannot confirm their own', async () => {
    const { service } = setup();
    const link = await service.create('u-c', FAMILY, {
      fromMemberId: C,
      toMemberId: D,
      kind: 'spouse',
    });
    await expect(service.confirm('u-c', FAMILY, link.id)).rejects.toMatchObject(
      errorCode('KIN_LINK_ACCESS_DENIED'),
    );
    await expect(service.confirm('u-e', FAMILY, link.id)).rejects.toMatchObject(
      errorCode('KIN_LINK_ACCESS_DENIED'),
    );
    await expect(
      service.confirm('u-d', FAMILY, link.id),
    ).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('rejecting or withdrawing deletes the proposal', async () => {
    const { service, rows } = setup();
    const link = await service.create('u-c', FAMILY, parent(C, E));
    await service.reject('u-c', FAMILY, link.id);
    expect(rows()).toHaveLength(0);
    const again = await service.create('u-c', FAMILY, parent(C, E));
    await service.reject('u-e', FAMILY, again.id);
    expect(rows()).toHaveLength(0);
  });

  it('an edit waits for approval while the old link stays in force', async () => {
    const { service, rows } = setup();
    const old = await service.create('u-a', FAMILY, parent(C, E));
    const proposal = await service.replace('u-c', FAMILY, old.id, {
      ...parent(C, E),
      variant: 'adoptive',
    });
    expect(proposal).toMatchObject({
      status: 'pending',
      replacesLinkId: old.id,
    });
    expect(rows().find((r) => r.id === old.id)?.status).toBe('confirmed');
    await service.confirm('u-e', FAMILY, proposal.id);
    expect(rows().find((r) => r.id === old.id)?.status).toBe('replaced');
    expect(rows().find((r) => r.id === proposal.id)).toMatchObject({
      status: 'confirmed',
      variant: 'adoptive',
    });
  });

  it('an edit must keep the same two people', async () => {
    const { service } = setup();
    const old = await service.create('u-a', FAMILY, parent(C, E));
    await expect(
      service.replace('u-a', FAMILY, old.id, parent(D, E)),
    ).rejects.toMatchObject(errorCode('KIN_LINK_INVALID_STATE'));
  });

  it('an admin edit applies at once', async () => {
    const { service, rows } = setup();
    const old = await service.create('u-a', FAMILY, parent(C, E));
    await service.replace('u-a', FAMILY, old.id, parent(C, E, 'step'));
    expect(rows().find((r) => r.id === old.id)?.status).toBe('replaced');
  });

  it('a member proposes removal; an admin removes at once', async () => {
    const { service, rows } = setup();
    const link = await service.create('u-a', FAMILY, parent(C, E));
    const removal = await service.remove('u-c', FAMILY, link.id);
    expect(removal).toMatchObject({ kind: 'removal', status: 'pending' });
    expect(rows().some((r) => r.id === link.id)).toBe(true);
    await service.confirm('u-e', FAMILY, removal!.id);
    expect(rows()).toHaveLength(0);

    const other = await service.create('u-a', FAMILY, parent(C, E));
    await expect(service.remove('u-a', FAMILY, other.id)).resolves.toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it('works out kinship per viewer, leaving hired caregivers off the tree', async () => {
    const { service } = setup();
    await service.create('u-a', FAMILY, parent(A, C));
    await service.create('u-a', FAMILY, parent(C, E));
    const forE = await service.kinshipFor(FAMILY, E);
    expect(forE.get(C)).toBe('father');
    expect(forE.get(A)).toBe('paternal_grandfather');
    expect(forE.get(D)).toBe('unknown');
    expect(forE.get(HIRED)).toBeNull();
    const forA = await service.kinshipFor(FAMILY, A);
    expect(forA.get(E)).toBe('grandchild_paternal');
    expect((await service.kinshipFor(FAMILY, HIRED)).get(A)).toBeNull();
  });

  it('pending links never change the words', async () => {
    const { service } = setup();
    await service.create('u-c', FAMILY, parent(C, E));
    expect((await service.kinshipFor(FAMILY, E)).get(C)).toBe('unknown');
  });

  it('previews a link without saving it', async () => {
    const { service, rows } = setup();
    await service.create('u-a', FAMILY, parent(A, C));
    const preview = await service.preview('u-e', FAMILY, parent(C, E));
    expect(preview).toMatchObject({
      valid: true,
      fromIsToTo: 'father',
      toIsToFrom: 'son',
    });
    expect(preview.kinship[A]).toBe('paternal_grandfather');
    expect(rows()).toHaveLength(1);
    await service.create('u-a', FAMILY, parent(C, E));
    await expect(
      service.preview('u-a', FAMILY, parent(E, A)),
    ).resolves.toMatchObject({ valid: false, violation: 'ancestor_cycle' });
  });
});

describe('KinLinksService: news about links (PR 7)', () => {
  const sent = (n: { notifyFamilyEvent: jest.Mock }) =>
    n.notifyFamilyEvent.mock.calls.map(
      ([e]: [{ recipientUserIds: string[]; metadata: { news: string } }]) => [
        e.metadata.news,
        [...e.recipientUserIds].sort(),
      ],
    );

  it('a proposal goes to the other person and the admins', async () => {
    const { service, notifications } = setup();
    await service.create('u-c', FAMILY, parent(B, C));
    expect(sent(notifications)).toEqual([['proposed', ['u-a', 'u-b']]]);
    expect(notifications.notifyFamilyEvent.mock.calls[0][0]).toMatchObject({
      type: 'family_kin_link',
      message: expect.stringContaining('Name u-c'),
    });
  });

  it("an admin's link tells the two people; a decision tells the proposer", async () => {
    const { service, notifications, rows } = setup();
    await service.create('u-a', FAMILY, parent(B, C));
    await service.create('u-d', FAMILY, {
      fromMemberId: C,
      toMemberId: D,
      kind: 'spouse',
    });
    const proposal = rows().find((r) => r.status === 'pending')!;
    await service.confirm('u-c', FAMILY, proposal.id);
    expect(sent(notifications)).toEqual([
      ['added', ['u-b', 'u-c']],
      ['proposed', ['u-a', 'u-c']],
      ['confirmed', ['u-d']],
    ]);
  });

  it('a refusal tells the proposer; a withdrawal tells nobody', async () => {
    const { service, notifications, rows } = setup();
    await service.create('u-d', FAMILY, {
      fromMemberId: C,
      toMemberId: D,
      kind: 'spouse',
    });
    await service.reject('u-c', FAMILY, rows()[0].id);
    await service.create('u-d', FAMILY, {
      fromMemberId: C,
      toMemberId: D,
      kind: 'spouse',
    });
    await service.reject('u-d', FAMILY, rows()[0].id);
    expect(sent(notifications).map(([news]) => news)).toEqual([
      'proposed',
      'rejected',
      'proposed',
    ]);
  });

  it('a failed notice never undoes the link', async () => {
    const { service, notifications, rows } = setup();
    notifications.notifyFamilyEvent.mockRejectedValue(new Error('down'));
    await service.create('u-a', FAMILY, parent(B, C));
    expect(rows()).toHaveLength(1);
  });
});

describe('KinLinksService: links for a new member (PR 5)', () => {
  const owner = { ownerUserId: 'u-a', ownerOnly: false };

  it('turns "the new person is X of M" into a stored link', () => {
    const { service } = setup();
    expect(service.specToLink({ relation: 'parent' }, NEW, C)).toMatchObject({
      fromMemberId: NEW,
      toMemberId: C,
      kind: 'parent',
      variant: 'birth',
    });
    expect(service.specToLink({ relation: 'child' }, NEW, C)).toMatchObject({
      fromMemberId: C,
      toMemberId: NEW,
      kind: 'parent',
    });
    expect(
      service.specToLink({ relation: 'sibling', older: 'member' }, NEW, C),
    ).toMatchObject({ kind: 'sibling', olderMemberId: C });
    expect(
      service.specToLink(
        { relation: 'declared', declaredCode: 'maternal_aunt_younger' },
        NEW,
        C,
      ),
    ).toMatchObject({
      fromMemberId: NEW,
      toMemberId: C,
      declaredCode: 'maternal_aunt_younger',
    });
  });

  it('defaults the anchor to the owner; a join by code may only use the owner', async () => {
    const { service } = setup();
    await expect(
      service.validateSpec(FAMILY, { relation: 'child' }, owner),
    ).resolves.toBe(A);
    await expect(
      service.validateSpec(
        FAMILY,
        { relation: 'child', memberId: C },
        { ownerUserId: 'u-a', ownerOnly: true },
      ),
    ).rejects.toMatchObject(errorCode('KIN_LINK_INVALID'));
    await expect(
      service.validateSpec(
        FAMILY,
        { relation: 'child', memberId: HIRED },
        owner,
      ),
    ).rejects.toMatchObject(errorCode('KIN_LINK_INVALID'));
  });

  it('refuses a spec that breaks a rule before anything is saved', async () => {
    const { service } = setup();
    await service.create('u-a', FAMILY, parent(A, E));
    await service.create('u-a', FAMILY, parent(B, E));
    await expect(
      service.validateSpec(FAMILY, { relation: 'parent', memberId: E }, owner),
    ).rejects.toMatchObject(errorCode('KIN_LINK_TOO_MANY_PARENTS'));
  });

  it('waits for the acceptance, then comes into force', async () => {
    const { service, rows } = setup();
    await service.proposeForNewMember(
      FAMILY,
      'u-a',
      NEW,
      { relation: 'spouse', memberId: D },
      D,
    );
    expect(rows()).toEqual([expect.objectContaining({ status: 'pending' })]);
    // A resend replaces the earlier proposal instead of piling up.
    await service.proposeForNewMember(
      FAMILY,
      'u-a',
      NEW,
      { relation: 'sibling', memberId: D },
      D,
    );
    expect(rows()).toHaveLength(1);
    expect(rows()[0].kind).toBe('sibling');
    await expect(
      service.confirmForNewMember(FAMILY, NEW, 'u-new'),
    ).resolves.toBe(1);
    expect(rows()[0].status).toBe('confirmed');
  });

  it('drops a proposal that no longer fits instead of blocking the member', async () => {
    const { service, rows } = setup();
    await service.proposeForNewMember(
      FAMILY,
      'u-a',
      NEW,
      { relation: 'child' },
      A,
    );
    // Meanwhile the pair got another link in force.
    rows().push({
      ...rows()[0],
      id: 'other',
      kind: 'spouse',
      variant: null,
      spouseStatus: 'current',
      status: 'confirmed',
    });
    await expect(
      service.confirmForNewMember(FAMILY, NEW, 'u-new'),
    ).resolves.toBe(0);
    expect(rows().some((r) => r.status === 'pending')).toBe(false);
  });

  it('tells a join request link back from the new person side', async () => {
    const { service } = setup();
    await service.proposeForNewMember(
      FAMILY,
      'u-new',
      NEW,
      { relation: 'sibling', older: 'new' },
      A,
    );
    const specs = await service.specsForNewMembers([NEW, C]);
    expect(specs.get(NEW)).toEqual({
      memberId: A,
      relation: 'sibling',
      older: 'new',
    });
    expect(specs.has(C)).toBe(false);
    await service.proposeForNewMember(
      FAMILY,
      'u-new',
      NEW,
      { relation: 'child' },
      A,
    );
    expect((await service.specsForNewMembers([NEW])).get(NEW)).toEqual({
      memberId: A,
      relation: 'child',
      variant: 'birth',
    });
  });

  it('a grandchild is stored as the member being the grandparent', async () => {
    const { service } = setup();
    expect(
      service.specToLink({ relation: 'grandchild', side: 'maternal' }, NEW, A),
    ).toMatchObject({
      fromMemberId: A,
      toMemberId: NEW,
      kind: 'declared',
      declaredCode: 'maternal_grandparent',
    });
    await service.proposeForNewMember(
      FAMILY,
      'u-a',
      NEW,
      { relation: 'grandchild', side: 'maternal' },
      A,
    );
    expect((await service.specsForNewMembers([NEW])).get(NEW)).toEqual({
      memberId: A,
      relation: 'grandchild',
      side: 'maternal',
    });
    const preview = await service.previewNew('u-a', FAMILY, {
      kinLink: { relation: 'grandchild', side: 'paternal', memberId: A },
      candidateMemberId: NEW,
    });
    expect(preview.newIsTo[A]).toBe('grandchild_paternal');
  });

  it('a refused invitation or request leaves nothing behind', async () => {
    const { service, rows } = setup();
    await service.proposeForNewMember(
      FAMILY,
      'u-a',
      NEW,
      { relation: 'child' },
      A,
    );
    await service.dropForNewMember(NEW);
    expect(rows()).toHaveLength(0);
  });

  it('previews what the new person would be to each member', async () => {
    const { service, rows } = setup();
    await service.create('u-a', FAMILY, parent(A, C));
    const preview = await service.previewNew('u-a', FAMILY, {
      kinLink: { relation: 'child', memberId: A },
    });
    expect(preview.valid).toBe(true);
    // Gender and age unknown before acceptance: neutral words.
    expect(preview.newIsTo[A]).toBe('child');
    expect(preview.newIsTo[C]).toBe('sibling');
    expect(preview.newIsTo[D]).toBe('unknown');
    expect(rows()).toHaveLength(1);
    // A join request being approved has a gender and a date of birth.
    const withCandidate = await service.previewNew('u-a', FAMILY, {
      kinLink: { relation: 'child', memberId: A },
      candidateMemberId: NEW,
    });
    expect(withCandidate.newIsTo[A]).toBe('son');
    expect(withCandidate.newIsTo[C]).toBe('younger_sibling');
    await expect(
      service.previewNew('u-c', FAMILY, { kinLink: { relation: 'child' } }),
    ).rejects.toMatchObject(errorCode('KIN_LINK_ACCESS_DENIED'));
  });
});

describe('KinLinksService: relationships to confirm (PR 6)', () => {
  afterEach(() => {
    for (const p of people) delete p.label;
  });

  it('creates a link told as "member is X of Y"', async () => {
    const { service, rows } = setup();
    await service.createFromSpec('u-a', FAMILY, {
      memberId: C,
      kinLink: { relation: 'child' },
    });
    expect(rows()[0]).toMatchObject({
      fromMemberId: A,
      toMemberId: C,
      kind: 'parent',
      status: 'confirmed',
    });
    // A new version between the same two people.
    await service.createFromSpec('u-a', FAMILY, {
      memberId: C,
      kinLink: { relation: 'child', variant: 'adoptive' },
      replacesLinkId: rows()[0].id,
    });
    expect(rows().find((r) => r.status === 'confirmed')?.variant).toBe(
      'adoptive',
    );
    await expect(
      service.createFromSpec('u-a', FAMILY, {
        memberId: HIRED,
        kinLink: { relation: 'child' },
      }),
    ).rejects.toMatchObject(errorCode('KIN_LINK_INVALID'));
    await expect(
      service.createFromSpec('u-a', FAMILY, {
        memberId: A,
        kinLink: { relation: 'spouse' },
      }),
    ).rejects.toMatchObject(errorCode('KIN_LINK_INVALID'));
  });

  it('lists what waits for the caller, never their own proposals', async () => {
    const { service } = setup();
    // C proposes to be D's spouse; D and admins decide, C waits.
    await service.createFromSpec('u-c', FAMILY, {
      memberId: C,
      kinLink: { relation: 'spouse', memberId: D },
    });
    expect((await service.attention('u-d', FAMILY)).toDecide).toHaveLength(1);
    expect((await service.attention('u-a', FAMILY)).toDecide).toHaveLength(1);
    expect((await service.attention('u-c', FAMILY)).toDecide).toHaveLength(0);
    expect((await service.attention('u-e', FAMILY)).toDecide).toHaveLength(0);
  });

  it('counts everything that needs attention', async () => {
    const { service } = setup();
    // A declared word wins over blood: no conflict, nothing to count.
    await service.create('u-a', FAMILY, parent(C, E));
    await service.createFromSpec('u-a', FAMILY, {
      memberId: E,
      kinLink: {
        relation: 'declared',
        declaredCode: 'paternal_uncle_younger',
        memberId: A,
      },
    });
    const forA = await service.attention('u-a', FAMILY);
    expect(forA.conflicts).toEqual([]);
    expect(forA.count).toBe(
      forA.toDecide.length + forA.conflicts.length + forA.suggestions.length,
    );
  });

  it('suggests links from old labels to admins only', async () => {
    const { service } = setup();
    people.find((p) => p.id === B)!.label = 'wife';
    people.find((p) => p.id === C)!.label = 'son';
    people.find((p) => p.id === D)!.label = 'grandmother';
    const forA = await service.attention('u-a', FAMILY);
    expect(forA.suggestions).toEqual(
      expect.arrayContaining([
        {
          memberId: B,
          kinLink: { relation: 'spouse', memberId: A },
          label: 'wife',
        },
        {
          memberId: C,
          kinLink: { relation: 'child', memberId: A },
          label: 'son',
        },
        { memberId: D, nudge: true, label: 'grandmother' },
      ]),
    );
    expect((await service.attention('u-c', FAMILY)).suggestions).toEqual([]);

    // Accepting one removes it: the member now has a link.
    await service.createFromSpec('u-a', FAMILY, {
      memberId: C,
      kinLink: { relation: 'child' },
    });
    const after = await service.attention('u-a', FAMILY);
    expect(after.suggestions.some((x) => x.memberId === C)).toBe(false);
  });
});

describe('kin link suggestions from labels', () => {
  const m = (id: string, familyLabel: string | null, isHired = false) => ({
    id,
    familyLabel,
    isHired,
  });

  it('pairs nothing when a one-of-a-kind label repeats', () => {
    expect(
      suggestFromLabels(
        'o',
        [
          m('o', 'other'),
          m('f1', 'father'),
          m('f2', 'father'),
          m('s1', 'son'),
          m('s2', 'son'),
        ],
        [],
      ),
    ).toEqual([
      { memberId: 'f1', nudge: true, label: 'father' },
      { memberId: 'f2', nudge: true, label: 'father' },
      {
        memberId: 's1',
        kinLink: { relation: 'child', memberId: 'o' },
        label: 'son',
      },
      {
        memberId: 's2',
        kinLink: { relation: 'child', memberId: 'o' },
        label: 'son',
      },
    ]);
  });

  it('skips the owner, hired caregivers, "other" and linked members', () => {
    expect(
      suggestFromLabels(
        'o',
        [
          m('o', 'father'),
          m('h', 'caregiver', true),
          m('x', 'other'),
          m('l', 'mother'),
        ],
        [{ fromMemberId: 'l', toMemberId: 'o', status: 'pending' }],
      ),
    ).toEqual([]);
  });
});

describe('kin link body and rules', () => {
  it('refuses stray fields and self links', () => {
    const ok = kinLinkBodySchema.safeParse({
      fromMemberId: A,
      toMemberId: B,
      kind: 'sibling',
      olderMemberId: A,
      halfSibling: true,
    });
    expect(ok.success).toBe(true);
    for (const bad of [
      { fromMemberId: A, toMemberId: A, kind: 'spouse' },
      { fromMemberId: A, toMemberId: B, kind: 'spouse', variant: 'birth' },
      { fromMemberId: A, toMemberId: B, kind: 'parent', olderMemberId: A },
      { fromMemberId: A, toMemberId: B, kind: 'sibling', olderMemberId: C },
      { fromMemberId: A, toMemberId: B, kind: 'declared' },
      {
        fromMemberId: A,
        toMemberId: B,
        kind: 'declared',
        declaredCode: 'father',
      },
      {
        fromMemberId: A,
        toMemberId: B,
        kind: 'parent',
        declaredCode: 'cousin',
      },
    ]) {
      expect(kinLinkBodySchema.safeParse(bad).success).toBe(false);
    }
  });

  it('normalises two-way links and keeps one-way ones', () => {
    expect(
      normalizeDirection({ fromMemberId: B, toMemberId: A, kind: 'spouse' }),
    ).toEqual({ fromMemberId: A, toMemberId: B, kind: 'spouse' });
    expect(
      normalizeDirection({ fromMemberId: B, toMemberId: A, kind: 'parent' }),
    ).toEqual({ fromMemberId: B, toMemberId: A, kind: 'parent' });
  });

  it('ignores pending links when checking a set', () => {
    expect(
      checkLinkSet([
        { fromMemberId: A, toMemberId: B, kind: 'parent', status: 'confirmed' },
        { fromMemberId: B, toMemberId: A, kind: 'parent', status: 'pending' },
      ]),
    ).toBeNull();
  });
});

describe('family kin links migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261216090000_family_kin_links',
      'migration.sql',
    ),
    'utf8',
  );

  it('creates one new table and touches no existing rows', () => {
    expect(sql).toMatch(/CREATE TABLE "public"\."family_kin_links"/);
    expect(sql).not.toMatch(
      /^\s*UPDATE\b|\bDROP\b|ALTER TABLE "public"\."family_members"/im,
    );
  });

  it('guards direction, self links and kinds in the database', () => {
    expect(sql).toContain('family_kin_links_not_self_check');
    expect(sql).toContain(
      `CHECK ("kind" NOT IN ('spouse', 'sibling') OR "from_member_id" < "to_member_id")`,
    );
    expect(sql).toContain(
      `'parent', 'spouse', 'sibling', 'declared', 'removal'`,
    );
  });

  it('allows one confirmed and one pending link per pair', () => {
    expect(sql).toMatch(
      /family_kin_links_one_confirmed_key[\s\S]*LEAST[\s\S]*WHERE "status" = 'confirmed'/,
    );
    expect(sql).toMatch(
      /family_kin_links_one_pending_key[\s\S]*LEAST[\s\S]*WHERE "status" = 'pending'/,
    );
  });

  it('deletes links with their member and keeps the table backend-only', () => {
    expect(sql).toMatch(
      /from_member_id_fkey"\s+FOREIGN KEY \("from_member_id"\) REFERENCES "public"\."family_members"\("id"\)\s+ON DELETE CASCADE/,
    );
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE "public"."family_kin_links"');
  });
});
