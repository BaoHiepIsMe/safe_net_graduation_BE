import { isKinshipCode, KinshipCode } from './kinship.codes';
import {
  computeKinship,
  KinGraph,
  KinLinkInput,
  KinMember,
} from './kinship.engine';
import { KINSHIP_WORDS } from './kinship.words';

/** The reads this needs; a Prisma client or transaction fits. */
export interface KinshipWordsDb {
  familyMember: {
    findMany(args: {
      where: Record<string, unknown>;
      select: Record<string, unknown>;
    }): Promise<unknown[]>;
  };
  familyKinLink: {
    findMany(args: {
      where: Record<string, unknown>;
      select: Record<string, unknown>;
    }): Promise<unknown[]>;
  };
}

interface MemberRow {
  id: string;
  userId: string;
  familyId: string;
  isHired: boolean;
  profile: { gender: string | null; dateOfBirth: Date | null } | null;
}

/**
 * What [subject] is to each other member of their families, by user id
 * ("Bà nội" for Minh, "Mẹ" for Huy): one engine run per viewer over the
 * links in force. Hired caregivers are not on the tree; a conflict or no
 * link gives no word. When two families disagree, the first word found wins.
 */
export async function kinshipWordsFor(
  db: KinshipWordsDb,
  subject: { userId?: string | null; memberId?: string | null },
): Promise<Map<string, KinshipCode>> {
  const words = new Map<string, KinshipCode>();
  if (!subject.userId && !subject.memberId) return words;
  const own = (await db.familyMember.findMany({
    where: {
      status: 'accepted',
      isHired: false,
      family: { status: 'active' },
      ...(subject.memberId
        ? { id: subject.memberId }
        : { userId: subject.userId }),
    },
    select: { id: true, familyId: true },
  })) as { id: string; familyId: string }[];
  if (own.length === 0) return words;
  const familyIds = own.map((m) => m.familyId);
  const [members, links] = await Promise.all([
    db.familyMember.findMany({
      where: { familyId: { in: familyIds }, status: 'accepted' },
      select: {
        id: true,
        userId: true,
        familyId: true,
        isHired: true,
        profile: { select: { gender: true, dateOfBirth: true } },
      },
    }) as Promise<MemberRow[]>,
    db.familyKinLink.findMany({
      where: { familyId: { in: familyIds }, status: 'confirmed' },
      select: {
        familyId: true,
        fromMemberId: true,
        toMemberId: true,
        kind: true,
        variant: true,
        spouseStatus: true,
        olderMemberId: true,
        declaredCode: true,
        status: true,
      },
    }) as Promise<(KinLinkInput & { familyId: string })[]>,
  ]);
  for (const mine of own) {
    const onTree = members.filter(
      (m) => m.familyId === mine.familyId && !m.isHired,
    );
    const kinMembers: KinMember[] = onTree.map((m) => ({
      id: m.id,
      gender:
        m.profile?.gender === 'male' || m.profile?.gender === 'female'
          ? m.profile.gender
          : null,
      dateOfBirth: m.profile?.dateOfBirth ?? null,
    }));
    const familyLinks = links.filter((l) => l.familyId === mine.familyId);
    if (familyLinks.length === 0) continue;
    const graph = new KinGraph(kinMembers, familyLinks);
    for (const viewer of onTree) {
      if (viewer.id === mine.id || words.has(viewer.userId)) continue;
      const code = computeKinship(
        viewer.id,
        kinMembers,
        familyLinks,
        graph,
      ).get(mine.id);
      if (code && isKinshipCode(code)) words.set(viewer.userId, code);
    }
  }
  return words;
}

/** "Hoa (Bà nội)", or the name alone without a word. */
export function nameWithKinship(
  name: string,
  code: KinshipCode | undefined,
  english: boolean,
): string {
  if (!code) return name;
  const word = KINSHIP_WORDS[code];
  return `${name} (${english ? word.en : word.vi})`;
}
