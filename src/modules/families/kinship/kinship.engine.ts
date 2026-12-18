import {
  compatibleCodes,
  fallbacksOf,
  Gender,
  gendered,
  isDeclarableCode,
  KinshipCode,
  KinshipResult,
  reverseDeclared,
} from './kinship.codes';

/**
 * Works out "what each member is to the viewer" from the confirmed kinship
 * links of one family (docs/family_kinship_plan.md, section 4). Pure: no I/O.
 *
 * Priority: a direct declared link (tier 1) beats blood (tier 2), which beats
 * one marriage step (tier 3). Inside a tier the shortest path wins; two
 * incompatible codes of the same tier and length are a `conflict`. Pending
 * links and former spouses are never used, siblings come from an explicit
 * link or a shared birth parent but never transitively, and a path is at most
 * 4 steps long.
 */

export interface KinMember {
  id: string;
  gender: Gender;
  dateOfBirth: Date | null;
}

export interface KinLinkInput {
  fromMemberId: string;
  toMemberId: string;
  kind: string;
  variant?: string | null;
  spouseStatus?: string | null;
  olderMemberId?: string | null;
  declaredCode?: string | null;
  status: string;
}

const MAX_STEPS = 4;

interface ParentEdge {
  id: string;
  variant: string;
}

interface Relation {
  memberId: string;
  code: KinshipCode;
  steps: number;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The family graph built from confirmed links between known members. */
export class KinGraph {
  private readonly members = new Map<string, KinMember>();
  private readonly parents = new Map<string, ParentEdge[]>();
  private readonly children = new Map<string, ParentEdge[]>();
  private readonly explicitSiblings = new Map<string, Set<string>>();
  private readonly olderInPair = new Map<string, string>();
  private readonly spouses = new Map<string, string[]>();
  readonly declared: KinLinkInput[] = [];

  constructor(members: KinMember[], links: KinLinkInput[]) {
    for (const member of members) this.members.set(member.id, member);
    for (const link of links) {
      if (link.status !== 'confirmed') continue;
      const { fromMemberId: from, toMemberId: to } = link;
      if (!this.members.has(from) || !this.members.has(to) || from === to) {
        continue;
      }
      switch (link.kind) {
        case 'parent': {
          const variant = link.variant ?? 'birth';
          push(this.parents, to, { id: from, variant });
          push(this.children, from, { id: to, variant });
          break;
        }
        case 'sibling':
          addToSet(this.explicitSiblings, from, to);
          addToSet(this.explicitSiblings, to, from);
          if (link.olderMemberId) {
            this.olderInPair.set(pairKey(from, to), link.olderMemberId);
          }
          break;
        case 'spouse':
          if ((link.spouseStatus ?? 'current') === 'current') {
            push(this.spouses, from, to);
            push(this.spouses, to, from);
          }
          break;
        case 'declared':
          if (isDeclarableCode(link.declaredCode)) this.declared.push(link);
          break;
      }
    }
    this.addSpouseParents();
  }

  /**
   * Product rule: the current spouse of a parent is that child's Bố/Mẹ too,
   * with no birth / step distinction. One pass over the linked children only,
   * so it never chains; a child already linked to the spouse keeps that link.
   */
  private addSpouseParents() {
    const implied: Array<[string, string]> = [];
    for (const [parent, kids] of this.children) {
      for (const kid of kids) {
        if (kid.variant === 'step') continue;
        for (const spouse of this.spousesOf(parent)) {
          if (spouse === kid.id) continue;
          if (this.parentsOf(kid.id).some((edge) => edge.id === spouse)) {
            continue;
          }
          if (implied.some(([s, k]) => s === spouse && k === kid.id)) continue;
          implied.push([spouse, kid.id]);
        }
      }
    }
    for (const [spouse, kid] of implied) {
      push(this.parents, kid, { id: spouse, variant: 'birth' });
      push(this.children, spouse, { id: kid, variant: 'birth' });
    }
  }

  gender(id: string): Gender {
    return this.members.get(id)?.gender ?? null;
  }

  parentsOf(id: string): ParentEdge[] {
    return this.parents.get(id) ?? [];
  }

  childrenOf(id: string): ParentEdge[] {
    return this.children.get(id) ?? [];
  }

  /** Birth and adoptive parents: the ones a family line goes through. */
  lineParents(id: string): string[] {
    return this.parentsOf(id)
      .filter((edge) => edge.variant !== 'step')
      .map((edge) => edge.id);
  }

  lineChildren(id: string): string[] {
    return this.childrenOf(id)
      .filter((edge) => edge.variant !== 'step')
      .map((edge) => edge.id);
  }

  spousesOf(id: string): string[] {
    return this.spouses.get(id) ?? [];
  }

  /**
   * An explicit sibling link, or at least one shared birth parent. Never
   * transitive: siblings of a sibling are not added.
   */
  siblingsOf(id: string): string[] {
    const result = new Set(this.explicitSiblings.get(id) ?? []);
    for (const parent of this.parentsOf(id)) {
      if (parent.variant !== 'birth') continue;
      for (const child of this.childrenOf(parent.id)) {
        if (child.variant === 'birth') result.add(child.id);
      }
    }
    result.delete(id);
    return [...result];
  }

  /**
   * Whether [a] is older than [b]: the sibling link says so first, then dates
   * of birth. Same date (twins) or a missing date gives null.
   */
  order(a: string, b: string): 'older' | 'younger' | null {
    const older = this.olderInPair.get(pairKey(a, b));
    if (older) return older === a ? 'older' : 'younger';
    const da = this.members.get(a)?.dateOfBirth?.getTime();
    const db = this.members.get(b)?.dateOfBirth?.getTime();
    if (da === undefined || db === undefined || da === db) return null;
    return da < db ? 'older' : 'younger';
  }
}

type Side = 'paternal' | 'maternal' | null;

const sideOf = (gender: Gender): Side =>
  gender === 'male' ? 'paternal' : gender === 'female' ? 'maternal' : null;

/** A sibling of the viewer's parent, by the parent's side and their order. */
function parentSibling(
  side: Side,
  order: 'older' | 'younger' | null,
  gender: Gender,
): KinshipCode | null {
  if (side === null) return null;
  if (side === 'paternal') {
    if (order === 'older') {
      return gendered(
        gender,
        'paternal_elder_uncle',
        'paternal_elder_aunt',
        'paternal_elder',
      );
    }
    if (order === 'younger') {
      return gender === 'male'
        ? 'paternal_uncle_younger'
        : gender === 'female'
          ? 'paternal_aunt_younger'
          : null;
    }
    return gender === 'male'
      ? 'paternal_uncle'
      : gender === 'female'
        ? 'paternal_aunt'
        : null;
  }
  if (order === 'older') {
    return gendered(
      gender,
      'maternal_elder_uncle',
      'maternal_elder_aunt',
      'maternal_elder',
    );
  }
  if (order === 'younger') {
    return gender === 'male'
      ? 'maternal_uncle_younger'
      : gender === 'female'
        ? 'maternal_aunt_younger'
        : null;
  }
  return gender === 'male'
    ? 'maternal_uncle'
    : gender === 'female'
      ? 'maternal_aunt'
      : null;
}

/**
 * A sibling of the viewer's grandparent [grand]. A grandfather's siblings go
 * by their order to him: Ông bác / Ông chú, Bà bác / Bà cô. A grandmother's
 * go like a mother's: Ông cậu, Bà dì.
 */
function grandparentSibling(
  graph: KinGraph,
  grand: string,
  sibling: string,
): KinshipCode | null {
  const gender = graph.gender(sibling);
  if (gender === null) return null;
  const grandGender = graph.gender(grand);
  if (grandGender === 'female') {
    return gender === 'male' ? 'grandmother_brother' : 'grandmother_sister';
  }
  if (grandGender !== 'male') return null;
  const order = graph.order(sibling, grand);
  if (gender === 'male') {
    return order === 'older'
      ? 'grandfather_elder_brother'
      : order === 'younger'
        ? 'grandfather_younger_brother'
        : 'grandfather_brother';
  }
  return order === 'older'
    ? 'grandfather_elder_sister'
    : order === 'younger'
      ? 'grandfather_younger_sister'
      : 'grandfather_sister';
}

/** Every blood relative of [viewer] within [MAX_STEPS] (tier 2). */
export function bloodRelations(graph: KinGraph, viewer: string): Relation[] {
  const out: Relation[] = [];
  const add = (memberId: string, code: KinshipCode | null, steps: number) => {
    if (code && memberId !== viewer && steps <= MAX_STEPS) {
      out.push({ memberId, code, steps });
    }
  };

  for (const parent of graph.parentsOf(viewer)) {
    const g = graph.gender(parent.id);
    if (parent.variant === 'step') {
      add(
        parent.id,
        gendered(g, 'step_father', 'step_mother', 'step_parent'),
        1,
      );
    } else if (parent.variant === 'adoptive') {
      add(
        parent.id,
        gendered(g, 'adoptive_father', 'adoptive_mother', 'adoptive_parent'),
        1,
      );
    } else {
      add(parent.id, gendered(g, 'father', 'mother', 'parent'), 1);
    }
  }
  for (const child of graph.childrenOf(viewer)) {
    add(
      child.id,
      gendered(graph.gender(child.id), 'son', 'daughter', 'child'),
      1,
    );
  }

  for (const sibling of graph.siblingsOf(viewer)) {
    const order = graph.order(sibling, viewer);
    add(
      sibling,
      order === 'older'
        ? gendered(
            graph.gender(sibling),
            'older_brother',
            'older_sister',
            'older_sibling',
          )
        : order === 'younger'
          ? 'younger_sibling'
          : 'sibling',
      1,
    );
    for (const nephew of graph.lineChildren(sibling)) {
      add(nephew, 'nephew_niece', 2);
      // A sibling's grandchildren call the viewer Ông/Bà bác, chú, cô...
      for (const grandNephew of graph.lineChildren(nephew)) {
        add(grandNephew, 'nephew_niece', 3);
      }
    }
  }

  for (const parent of graph.lineParents(viewer)) {
    const side = sideOf(graph.gender(parent));
    for (const grand of graph.lineParents(parent)) {
      const g = graph.gender(grand);
      add(
        grand,
        side === 'paternal'
          ? gendered(
              g,
              'paternal_grandfather',
              'paternal_grandmother',
              'paternal_grandparent',
            )
          : side === 'maternal'
            ? gendered(
                g,
                'maternal_grandfather',
                'maternal_grandmother',
                'maternal_grandparent',
              )
            : 'grandparent',
        2,
      );
      for (const great of graph.lineParents(grand)) {
        add(
          great,
          gendered(
            graph.gender(great),
            'great_grandfather',
            'great_grandmother',
            'great_grandparent',
          ),
          3,
        );
      }
      for (const grandSibling of graph.siblingsOf(grand)) {
        add(grandSibling, grandparentSibling(graph, grand, grandSibling), 3);
      }
    }
    for (const auntUncle of graph.siblingsOf(parent)) {
      const order = graph.order(auntUncle, parent);
      add(auntUncle, parentSibling(side, order, graph.gender(auntUncle)), 2);
      // Cousins rank by their parents, not by their own age: a child of the
      // parent's elder sibling is always Anh/Chị, of a younger one always Em.
      for (const cousin of graph.lineChildren(auntUncle)) {
        add(
          cousin,
          order === 'older'
            ? gendered(
                graph.gender(cousin),
                'cousin_older_male',
                'cousin_older_female',
                'cousin_older',
              )
            : order === 'younger'
              ? 'cousin_younger'
              : 'cousin',
          3,
        );
        for (const child of graph.lineChildren(cousin)) {
          add(child, 'nephew_niece', 4);
        }
      }
    }
  }

  for (const child of graph.lineChildren(viewer)) {
    const g = graph.gender(child);
    for (const grandchild of graph.lineChildren(child)) {
      add(
        grandchild,
        g === 'male'
          ? 'grandchild_paternal'
          : g === 'female'
            ? 'grandchild_maternal'
            : 'grandchild',
        2,
      );
      for (const great of graph.lineChildren(grandchild)) {
        add(great, 'great_grandchild', 3);
      }
    }
  }
  return out;
}

/** What the spouse [m] of the viewer's relative [x] (code [xCode]) is. */
function spouseOfRelative(
  graph: KinGraph,
  xCode: KinshipCode,
  x: string,
  m: string,
): KinshipCode | null {
  const mGender = graph.gender(m);
  switch (xCode) {
    case 'father':
      return 'father_wife';
    case 'mother':
      return 'mother_husband';
    case 'parent':
      return 'parent_spouse';
    // Central usage: the spouse of a parent's elder sibling is Bác; of a
    // younger one Thím (father's brother), Chú (either parent's sister) or
    // Mợ (any brother of the mother).
    case 'paternal_elder_uncle':
      return 'paternal_elder_uncle_wife';
    case 'paternal_elder_aunt':
      return 'paternal_elder_aunt_husband';
    case 'paternal_uncle_younger':
      return 'paternal_uncle_wife';
    case 'paternal_aunt_younger':
      return 'paternal_aunt_husband';
    case 'maternal_elder_uncle':
    case 'maternal_uncle_younger':
    case 'maternal_uncle':
      return 'maternal_uncle_wife';
    case 'maternal_elder_aunt':
      return 'maternal_elder_aunt_husband';
    case 'maternal_aunt_younger':
      return 'maternal_aunt_husband';
    case 'older_brother':
      return 'older_brother_wife';
    case 'older_sister':
      return 'older_sister_husband';
    case 'younger_sibling': {
      const g = graph.gender(x);
      return g === 'male'
        ? 'younger_brother_wife'
        : g === 'female'
          ? 'younger_sister_husband'
          : 'sibling_spouse';
    }
    case 'older_sibling':
    case 'sibling':
      return 'sibling_spouse';
    case 'son':
      return mGender === 'male' ? 'son_in_law' : 'daughter_in_law';
    case 'daughter':
      return mGender === 'female' ? 'daughter_in_law' : 'son_in_law';
    case 'child':
      return gendered(mGender, 'son_in_law', 'daughter_in_law', 'child_in_law');
    default:
      return null;
  }
}

/** What the relative [m] (code [mCode] to the spouse) of the viewer's spouse is. */
function relativeOfSpouse(
  graph: KinGraph,
  spouse: string,
  mCode: KinshipCode,
  m: string,
): KinshipCode | null {
  const wife = graph.gender(spouse) === 'female';
  const husband = graph.gender(spouse) === 'male';
  const mGender = graph.gender(m);
  switch (mCode) {
    case 'father':
    case 'mother':
    case 'parent':
    case 'adoptive_father':
    case 'adoptive_mother':
    case 'adoptive_parent':
      if (wife) {
        return gendered(
          mGender,
          'father_in_law_wife',
          'mother_in_law_wife',
          'parent_in_law',
        );
      }
      if (husband) {
        return gendered(
          mGender,
          'father_in_law_husband',
          'mother_in_law_husband',
          'parent_in_law',
        );
      }
      return 'parent_in_law';
    case 'older_brother':
      return wife
        ? 'wife_older_brother'
        : husband
          ? 'husband_older_brother'
          : 'sibling_in_law';
    case 'older_sister':
      return wife
        ? 'wife_older_sister'
        : husband
          ? 'husband_older_sister'
          : 'sibling_in_law';
    case 'younger_sibling':
      return wife
        ? 'wife_younger_sibling'
        : husband
          ? 'husband_younger_sibling'
          : 'sibling_in_law';
    case 'older_sibling':
    case 'sibling':
      return 'sibling_in_law';
    case 'nephew_niece':
      return 'nephew_niece';
    default:
      return null;
  }
}

/** Relatives through exactly one current marriage, at either end (tier 3). */
function marriageRelations(
  graph: KinGraph,
  viewer: string,
  blood: Relation[],
): Relation[] {
  const out: Relation[] = [];
  const add = (memberId: string, code: KinshipCode | null, steps: number) => {
    if (code && memberId !== viewer && steps <= MAX_STEPS) {
      out.push({ memberId, code, steps });
    }
  };
  for (const spouse of graph.spousesOf(viewer)) {
    add(spouse, gendered(graph.gender(spouse), 'husband', 'wife', 'spouse'), 1);
    for (const relative of bloodRelations(graph, spouse)) {
      add(
        relative.memberId,
        relativeOfSpouse(graph, spouse, relative.code, relative.memberId),
        relative.steps + 1,
      );
    }
  }
  for (const relative of blood) {
    for (const spouse of graph.spousesOf(relative.memberId)) {
      add(
        spouse,
        spouseOfRelative(graph, relative.code, relative.memberId, spouse),
        relative.steps + 1,
      );
    }
  }
  return out;
}

/** Declared links touching the viewer (tier 1). */
function declaredRelations(graph: KinGraph, viewer: string): Relation[] {
  const out: Relation[] = [];
  for (const link of graph.declared) {
    if (!isDeclarableCode(link.declaredCode)) continue;
    // "from is [code] of to".
    if (link.toMemberId === viewer) {
      out.push({
        memberId: link.fromMemberId,
        code: link.declaredCode,
        steps: 1,
      });
    } else if (link.fromMemberId === viewer) {
      out.push({
        memberId: link.toMemberId,
        code: reverseDeclared(link.declaredCode, graph.gender(link.toMemberId)),
        steps: 1,
      });
    }
  }
  return out;
}

/** Picks one code from same-tier, same-length candidates, or `conflict`. */
function settle(codes: KinshipCode[]): KinshipResult {
  const unique = [...new Set(codes)];
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      if (!compatibleCodes(unique[i], unique[j])) return 'conflict';
    }
  }
  // The most specific code is the one no other code falls back from.
  return (
    unique.find((code) =>
      unique.every((other) => !fallbacksOf(other).includes(code)),
    ) ?? unique[0]
  );
}

/**
 * The kinship of every member (but the viewer) to [viewerId]: a code,
 * `conflict` or `unknown`.
 */
export function computeKinship(
  viewerId: string,
  members: KinMember[],
  links: KinLinkInput[],
  graph: KinGraph = new KinGraph(members, links),
): Map<string, KinshipResult> {
  const blood = bloodRelations(graph, viewerId);
  const tiers: Relation[][] = [
    declaredRelations(graph, viewerId),
    blood,
    marriageRelations(graph, viewerId, blood),
  ];
  const result = new Map<string, KinshipResult>();
  for (const member of members) {
    if (member.id === viewerId) continue;
    let settled: KinshipResult = 'unknown';
    for (const tier of tiers) {
      const found = tier.filter((r) => r.memberId === member.id);
      if (found.length === 0) continue;
      const shortest = Math.min(...found.map((r) => r.steps));
      settled = settle(
        found.filter((r) => r.steps === shortest).map((r) => r.code),
      );
      break;
    }
    result.set(member.id, settled);
  }
  return result;
}

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function addToSet(map: Map<string, Set<string>>, key: string, value: string) {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}
