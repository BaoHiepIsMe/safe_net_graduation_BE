import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KINSHIP_CODES } from './kinship.codes';
import { kinshipWordsFor, nameWithKinship } from './kinship-words';
import { KINSHIP_WORDS } from './kinship.words';

const FAMILY = 'f1';

/** Grandma Hoa (h), her son Huy (u), his wife Lan (l), their son Minh (m). */
function db() {
  const members = [
    { id: 'h', userId: 'u-h', gender: 'female', dob: '1950-01-01' },
    { id: 'u', userId: 'u-u', gender: 'male', dob: '1975-01-01' },
    { id: 'l', userId: 'u-l', gender: 'female', dob: '1978-01-01' },
    { id: 'm', userId: 'u-m', gender: 'male', dob: '2005-01-01' },
    {
      id: 'c',
      userId: 'u-c',
      gender: 'female',
      dob: '1990-01-01',
      hired: true,
    },
  ].map((m) => ({
    id: m.id,
    userId: m.userId,
    familyId: FAMILY,
    isHired: Boolean(m.hired),
    profile: { gender: m.gender, dateOfBirth: new Date(m.dob) },
  }));
  const link = (from: string, to: string, kind: string) => ({
    familyId: FAMILY,
    fromMemberId: from,
    toMemberId: to,
    kind,
    variant: kind === 'parent' ? 'birth' : null,
    spouseStatus: kind === 'spouse' ? 'current' : null,
    olderMemberId: null,
    declaredCode: null,
    status: 'confirmed',
  });
  const links = [
    link('h', 'u', 'parent'),
    link('l', 'u', 'spouse'),
    link('u', 'm', 'parent'),
    link('l', 'm', 'parent'),
  ];
  return {
    familyMember: {
      findMany: jest.fn((args: { where: Record<string, unknown> }) =>
        Promise.resolve(
          'status' in args.where && 'isHired' in args.where
            ? members
                .filter(
                  (m) =>
                    !m.isHired &&
                    (m.id === args.where.id || m.userId === args.where.userId),
                )
                .map((m) => ({ id: m.id, familyId: m.familyId }))
            : members,
        ),
      ),
    },
    familyKinLink: { findMany: jest.fn(() => Promise.resolve(links)) },
  };
}

describe('kinship words for notifications (PR 7)', () => {
  it('gives each recipient their own word for the same person', async () => {
    const words = await kinshipWordsFor(db(), { memberId: 'h' });
    expect(words.get('u-u')).toBe('mother');
    expect(words.get('u-m')).toBe('paternal_grandmother');
    // Lan is Hoa's daughter-in-law: Hoa is her mother-in-law.
    expect(words.get('u-l')).toBe('mother_in_law_husband');
    // Hired caregivers are not on the family tree.
    expect(words.has('u-c')).toBe(false);
    expect(words.has('u-h')).toBe(false);

    expect(nameWithKinship('Hoa', words.get('u-m'), false)).toBe(
      'Hoa (Bà nội)',
    );
    expect(nameWithKinship('Hoa', words.get('u-u'), true)).toBe('Hoa (Mother)');
    expect(nameWithKinship('Hoa', undefined, false)).toBe('Hoa');
  });

  it('finds the subject by user id too, and nothing without links', async () => {
    const store = db();
    expect((await kinshipWordsFor(store, { userId: 'u-m' })).get('u-u')).toBe(
      'son',
    );
    store.familyKinLink.findMany.mockResolvedValue([]);
    expect((await kinshipWordsFor(store, { userId: 'u-m' })).size).toBe(0);
    expect((await kinshipWordsFor(store, {})).size).toBe(0);
  });

  it('has a word for every code, the same as the app', () => {
    for (const code of KINSHIP_CODES) {
      expect(KINSHIP_WORDS[code]?.vi).toBeTruthy();
    }
    const app = readFileSync(
      join(
        __dirname,
        '../../../../../lib/features/family/presentation/family_texts.dart',
      ),
      'utf8',
    );
    for (const { vi } of Object.values(KINSHIP_WORDS)) {
      expect(app).toContain(`('${vi}',`);
    }
  });
});
