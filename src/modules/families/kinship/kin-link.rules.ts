import type { KinLinkInput } from './kinship.engine';

/**
 * Checks on a whole set of confirmed links, run before a link is saved or
 * confirmed (docs/family_kinship_plan.md, section 4): at most two birth
 * parents, nobody their own ancestor, and no circle in "who is older".
 */
export type KinRuleViolation =
  'too_many_parents' | 'ancestor_cycle' | 'sibling_order_cycle';

export const SYMMETRIC_KINDS = ['spouse', 'sibling'] as const;

/** Two-way kinds are stored once, smaller member id first. */
export function normalizeDirection<
  T extends { kind: string; fromMemberId: string; toMemberId: string },
>(link: T): T {
  if (
    (SYMMETRIC_KINDS as readonly string[]).includes(link.kind) &&
    link.fromMemberId > link.toMemberId
  ) {
    return {
      ...link,
      fromMemberId: link.toMemberId,
      toMemberId: link.fromMemberId,
    };
  }
  return link;
}

export function checkLinkSet(links: KinLinkInput[]): KinRuleViolation | null {
  const confirmed = links.filter((link) => link.status === 'confirmed');

  const birthParents = new Map<string, number>();
  const childrenOf = new Map<string, string[]>();
  const youngerOf = new Map<string, string[]>();
  for (const link of confirmed) {
    if (link.kind === 'parent') {
      if ((link.variant ?? 'birth') === 'birth') {
        const count = (birthParents.get(link.toMemberId) ?? 0) + 1;
        if (count > 2) return 'too_many_parents';
        birthParents.set(link.toMemberId, count);
      }
      push(childrenOf, link.fromMemberId, link.toMemberId);
    } else if (link.kind === 'sibling' && link.olderMemberId) {
      const younger =
        link.olderMemberId === link.fromMemberId
          ? link.toMemberId
          : link.fromMemberId;
      push(youngerOf, link.olderMemberId, younger);
    }
  }
  if (hasCycle(childrenOf)) return 'ancestor_cycle';
  if (hasCycle(youngerOf)) return 'sibling_order_cycle';
  return null;
}

function hasCycle(edges: Map<string, string[]>): boolean {
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (node: string): boolean => {
    const seen = state.get(node);
    if (seen === 'visiting') return true;
    if (seen === 'done') return false;
    state.set(node, 'visiting');
    for (const next of edges.get(node) ?? []) {
      if (visit(next)) return true;
    }
    state.set(node, 'done');
    return false;
  };
  return [...edges.keys()].some((node) => visit(node));
}

function push(map: Map<string, string[]>, key: string, value: string) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
