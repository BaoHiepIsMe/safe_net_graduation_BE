import { Prisma } from '../../../generated/prisma/client';
import { findCareManagerUserIds } from '../../families/care-scope.util';

type Db = Prisma.TransactionClient;

export interface DobReviewers {
  /** Care managers of the user in any of their active families. */
  reviewerIds: string[];
  /** The user's accepted memberships, oldest first. */
  memberships: Array<{ familyId: string; memberId: string }>;
}

/**
 * Who may approve a date-of-birth change of [userId]: their care managers
 * (hired managers only within their scope), never the user themselves.
 */
export async function findDobReviewers(
  db: Db,
  userId: string,
): Promise<DobReviewers> {
  const memberships = await db.familyMember.findMany({
    where: { userId, status: 'accepted', family: { status: 'active' } },
    select: { id: true, familyId: true },
    orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
  });
  const reviewers = new Set<string>();
  for (const membership of memberships) {
    const ids = await findCareManagerUserIds(db, membership.familyId, {
      memberId: membership.id,
      userId,
    });
    ids.forEach((id) => reviewers.add(id));
  }
  return {
    reviewerIds: [...reviewers],
    memberships: memberships.map((m) => ({
      familyId: m.familyId,
      memberId: m.id,
    })),
  };
}

/** `dd/MM/yyyy`, or a phrase for no date. */
export function displayDob(value: Date | null): string {
  if (!value) return 'chưa nhập';
  const iso = value.toISOString().slice(0, 10);
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}
