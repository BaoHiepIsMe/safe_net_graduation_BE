import type { KinLinkSpec } from '../dto/kin-link.dto';

/**
 * What an old relationship label says about a member, read as a link to the
 * owner. Labels were always chosen "as seen by the owner".
 */
const LABEL_SPECS: Record<string, KinLinkSpec['relation'] | 'nudge'> = {
  father: 'parent',
  mother: 'parent',
  husband: 'spouse',
  wife: 'spouse',
  son: 'child',
  daughter: 'child',
  brother: 'sibling',
  sister: 'sibling',
  // The side (nội / ngoại) is not in the label: ask instead of guessing.
  grandfather: 'nudge',
  grandmother: 'nudge',
  grandchild: 'nudge',
  // A grandparent by side, Cô / Chú / Bác or an in-law sits two steps away
  // or across a marriage: one link cannot say it, so ask.
  paternal_grandfather: 'nudge',
  paternal_grandmother: 'nudge',
  maternal_grandfather: 'nudge',
  maternal_grandmother: 'nudge',
  uncle: 'nudge',
  aunt: 'nudge',
  elder_uncle: 'nudge',
  son_in_law: 'nudge',
  daughter_in_law: 'nudge',
};

/** Labels the owner can only have one of; two of them cannot both be right. */
const SINGLE_LABELS = new Set(['father', 'mother', 'husband', 'wife']);

export type KinSuggestion =
  /** "Huy (Bố) có thể là cha/mẹ của chủ nhóm?" — accept, or correct it. */
  | { memberId: string; kinLink: KinLinkSpec; label: string }
  /** "Hãy nối quan hệ cho {tên}": the label cannot be turned into a link. */
  | { memberId: string; nudge: true; label: string };

interface LabelledMember {
  id: string;
  familyLabel: string | null;
  isHired: boolean;
}

/**
 * Suggestions from old labels (docs/family_kinship_plan.md, section 9).
 * Nothing is created: an admin accepts or corrects each one. A member who
 * already has any link (pending or in force) gets none, and several members
 * sharing a one-of-a-kind label ("Bố" twice) only get a nudge.
 */
export function suggestFromLabels(
  ownerMemberId: string,
  members: LabelledMember[],
  links: { fromMemberId: string; toMemberId: string; status: string }[],
): KinSuggestion[] {
  const linked = new Set<string>();
  for (const link of links) {
    if (link.status === 'replaced') continue;
    linked.add(link.fromMemberId);
    linked.add(link.toMemberId);
  }
  const count = new Map<string, number>();
  for (const m of members) {
    if (m.familyLabel) {
      count.set(m.familyLabel, (count.get(m.familyLabel) ?? 0) + 1);
    }
  }
  const suggestions: KinSuggestion[] = [];
  for (const m of members) {
    const label = m.familyLabel;
    if (m.id === ownerMemberId || m.isHired || linked.has(m.id) || !label) {
      continue;
    }
    const relation = LABEL_SPECS[label];
    if (!relation) continue;
    const ambiguous = SINGLE_LABELS.has(label) && (count.get(label) ?? 0) > 1;
    suggestions.push(
      relation === 'nudge' || ambiguous
        ? { memberId: m.id, nudge: true, label }
        : {
            memberId: m.id,
            kinLink: { relation, memberId: ownerMemberId },
            label,
          },
    );
  }
  return suggestions;
}
