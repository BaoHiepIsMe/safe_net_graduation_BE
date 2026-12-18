/**
 * Kinship codes: "what member M is to viewer V" (docs/family_kinship_plan.md,
 * section 5). The BE returns a code; each app turns it into words (Central
 * usage and English), so the codes never change with the wording.
 *
 * Gendered codes have a neutral fallback for a member with no gender, and
 * ordered codes (older / younger) have one for an unknown order.
 */
export const KINSHIP_CODES = [
  // Parents
  'father',
  'mother',
  'parent',
  'step_father',
  'step_mother',
  'step_parent',
  'adoptive_father',
  'adoptive_mother',
  'adoptive_parent',
  'father_wife',
  'mother_husband',
  'parent_spouse',
  // Grandparents and above
  'paternal_grandfather',
  'paternal_grandmother',
  'paternal_grandparent',
  'maternal_grandfather',
  'maternal_grandmother',
  'maternal_grandparent',
  'grandparent',
  'great_grandfather',
  'great_grandmother',
  'great_grandparent',
  // Parent's siblings, by blood (side of the parent; older / younger than them)
  'paternal_elder_uncle',
  'paternal_elder_aunt',
  'paternal_elder',
  'paternal_uncle_younger',
  'paternal_aunt_younger',
  'paternal_uncle',
  'paternal_aunt',
  'maternal_elder_uncle',
  'maternal_elder_aunt',
  'maternal_elder',
  'maternal_uncle_younger',
  'maternal_aunt_younger',
  'maternal_uncle',
  'maternal_aunt',
  // Parent's siblings' spouses (Central usage: the spouse of an elder
  // sibling of either parent is Bác, of a younger one Thím / Mợ / Chú)
  'paternal_uncle_wife',
  'paternal_aunt_husband',
  'maternal_uncle_wife',
  'maternal_aunt_husband',
  'paternal_elder_uncle_wife',
  'paternal_elder_aunt_husband',
  'maternal_elder_aunt_husband',
  // Grandparents' siblings: a grandfather's go by order (Ông bác, Ông chú,
  // Bà bác, Bà cô), a grandmother's like a mother's (Ông cậu, Bà dì)
  'grandfather_elder_brother',
  'grandfather_younger_brother',
  'grandfather_brother',
  'grandfather_elder_sister',
  'grandfather_younger_sister',
  'grandfather_sister',
  'grandmother_brother',
  'grandmother_sister',
  // Siblings
  'older_brother',
  'older_sister',
  'older_sibling',
  'younger_sibling',
  'sibling',
  // Siblings' spouses
  'older_brother_wife',
  'older_sister_husband',
  'younger_brother_wife',
  'younger_sister_husband',
  'sibling_spouse',
  // Cousins (order follows the parents, not the cousins' own ages)
  'cousin_older_male',
  'cousin_older_female',
  'cousin_older',
  'cousin_younger',
  'cousin',
  // Spouse
  'husband',
  'wife',
  'spouse',
  // Children and below
  'son',
  'daughter',
  'child',
  'son_in_law',
  'daughter_in_law',
  'child_in_law',
  'grandchild_paternal',
  'grandchild_maternal',
  'grandchild',
  'great_grandchild',
  'nephew_niece',
  // In-laws through the viewer's spouse
  'father_in_law_wife',
  'mother_in_law_wife',
  'father_in_law_husband',
  'mother_in_law_husband',
  'parent_in_law',
  'wife_older_brother',
  'wife_older_sister',
  'wife_younger_sibling',
  'husband_older_brother',
  'husband_older_sister',
  'husband_younger_sibling',
  'sibling_in_law',
] as const;

export type KinshipCode = (typeof KINSHIP_CODES)[number];

/** Engine results that are not a relationship: the app shows the name only. */
export type KinshipResult = KinshipCode | 'conflict' | 'unknown';

export type Gender = 'male' | 'female' | null;

const gendered = <T extends KinshipCode>(
  gender: Gender,
  male: T,
  female: T,
  neutral: T,
): T => (gender === 'male' ? male : gender === 'female' ? female : neutral);

/**
 * A more specific code and the neutral one it falls back to are the same
 * relationship ("Anh" and "Anh/Chị"): never a conflict.
 */
const FALLBACK: Partial<Record<KinshipCode, KinshipCode[]>> = {
  father: ['parent'],
  mother: ['parent'],
  step_father: ['step_parent'],
  step_mother: ['step_parent'],
  adoptive_father: ['adoptive_parent'],
  adoptive_mother: ['adoptive_parent'],
  father_wife: ['parent_spouse'],
  mother_husband: ['parent_spouse'],
  paternal_grandfather: ['paternal_grandparent', 'grandparent'],
  paternal_grandmother: ['paternal_grandparent', 'grandparent'],
  paternal_grandparent: ['grandparent'],
  maternal_grandfather: ['maternal_grandparent', 'grandparent'],
  maternal_grandmother: ['maternal_grandparent', 'grandparent'],
  maternal_grandparent: ['grandparent'],
  great_grandfather: ['great_grandparent'],
  great_grandmother: ['great_grandparent'],
  paternal_elder_uncle: ['paternal_elder', 'paternal_uncle'],
  paternal_elder_aunt: ['paternal_elder', 'paternal_aunt'],
  paternal_uncle_younger: ['paternal_uncle'],
  paternal_aunt_younger: ['paternal_aunt'],
  maternal_elder_uncle: ['maternal_elder', 'maternal_uncle'],
  maternal_elder_aunt: ['maternal_elder', 'maternal_aunt'],
  maternal_uncle_younger: ['maternal_uncle'],
  maternal_aunt_younger: ['maternal_aunt'],
  grandfather_elder_brother: ['grandfather_brother'],
  grandfather_younger_brother: ['grandfather_brother'],
  grandfather_elder_sister: ['grandfather_sister'],
  grandfather_younger_sister: ['grandfather_sister'],
  older_brother: ['older_sibling', 'sibling'],
  older_sister: ['older_sibling', 'sibling'],
  older_sibling: ['sibling'],
  younger_sibling: ['sibling'],
  older_brother_wife: ['sibling_spouse'],
  older_sister_husband: ['sibling_spouse'],
  younger_brother_wife: ['sibling_spouse'],
  younger_sister_husband: ['sibling_spouse'],
  cousin_older_male: ['cousin_older', 'cousin'],
  cousin_older_female: ['cousin_older', 'cousin'],
  cousin_older: ['cousin'],
  cousin_younger: ['cousin'],
  husband: ['spouse'],
  wife: ['spouse'],
  son: ['child'],
  daughter: ['child'],
  son_in_law: ['child_in_law'],
  daughter_in_law: ['child_in_law'],
  grandchild_paternal: ['grandchild'],
  grandchild_maternal: ['grandchild'],
  father_in_law_wife: ['parent_in_law'],
  mother_in_law_wife: ['parent_in_law'],
  father_in_law_husband: ['parent_in_law'],
  mother_in_law_husband: ['parent_in_law'],
  wife_older_brother: ['sibling_in_law'],
  wife_older_sister: ['sibling_in_law'],
  wife_younger_sibling: ['sibling_in_law'],
  husband_older_brother: ['sibling_in_law'],
  husband_older_sister: ['sibling_in_law'],
  husband_younger_sibling: ['sibling_in_law'],
};

/** The neutral codes [code] falls back to, most specific first. */
export const fallbacksOf = (code: KinshipCode): KinshipCode[] =>
  FALLBACK[code] ?? [];

/** True when one code is the other or a neutral fallback of it. */
export function compatibleCodes(a: KinshipCode, b: KinshipCode): boolean {
  return (
    a === b ||
    (FALLBACK[a]?.includes(b) ?? false) ||
    (FALLBACK[b]?.includes(a) ?? false)
  );
}

/**
 * Codes that may be declared directly between two members when the person in
 * between is not in the family (section 3.2). Each has a reverse, worked out
 * by [reverseDeclared]. "nephew_niece" is not declarable: its reverse cannot
 * tell the aunt's side.
 */
export const DECLARABLE_CODES = [
  'paternal_grandfather',
  'paternal_grandmother',
  'paternal_grandparent',
  'maternal_grandfather',
  'maternal_grandmother',
  'maternal_grandparent',
  'great_grandfather',
  'great_grandmother',
  'great_grandparent',
  'paternal_elder_uncle',
  'paternal_elder_aunt',
  'paternal_elder',
  'paternal_uncle_younger',
  'paternal_aunt_younger',
  'paternal_uncle',
  'paternal_aunt',
  'maternal_elder_uncle',
  'maternal_elder_aunt',
  'maternal_elder',
  'maternal_uncle_younger',
  'maternal_aunt_younger',
  'maternal_uncle',
  'maternal_aunt',
  'paternal_uncle_wife',
  'paternal_aunt_husband',
  'maternal_uncle_wife',
  'maternal_aunt_husband',
  'paternal_elder_uncle_wife',
  'paternal_elder_aunt_husband',
  'maternal_elder_aunt_husband',
  'grandfather_elder_brother',
  'grandfather_younger_brother',
  'grandfather_brother',
  'grandfather_elder_sister',
  'grandfather_younger_sister',
  'grandfather_sister',
  'grandmother_brother',
  'grandmother_sister',
  'cousin_older_male',
  'cousin_older_female',
  'cousin_older',
  'cousin_younger',
  'cousin',
  'father_in_law_wife',
  'mother_in_law_wife',
  'father_in_law_husband',
  'mother_in_law_husband',
  'parent_in_law',
  'wife_older_brother',
  'wife_older_sister',
  'wife_younger_sibling',
  'husband_older_brother',
  'husband_older_sister',
  'husband_younger_sibling',
  'sibling_in_law',
] as const satisfies readonly KinshipCode[];

export type DeclarableCode = (typeof DECLARABLE_CODES)[number];

/**
 * "X is [code] of Y" read the other way: what Y is to X. [yGender] is Y's
 * gender; the side or order comes from the code itself.
 */
export function reverseDeclared(
  code: DeclarableCode,
  yGender: Gender,
): KinshipCode {
  switch (code) {
    case 'paternal_grandfather':
    case 'paternal_grandmother':
    case 'paternal_grandparent':
      return 'grandchild_paternal';
    case 'maternal_grandfather':
    case 'maternal_grandmother':
    case 'maternal_grandparent':
      return 'grandchild_maternal';
    case 'great_grandfather':
    case 'great_grandmother':
    case 'great_grandparent':
      return 'great_grandchild';
    case 'cousin_older_male':
    case 'cousin_older_female':
    case 'cousin_older':
      return 'cousin_younger';
    case 'cousin_younger':
      return gendered(
        yGender,
        'cousin_older_male',
        'cousin_older_female',
        'cousin_older',
      );
    case 'cousin':
      return 'cousin';
    // X is a parent of Y's wife: Y is X's daughter's husband.
    case 'father_in_law_wife':
    case 'mother_in_law_wife':
      return 'son_in_law';
    case 'father_in_law_husband':
    case 'mother_in_law_husband':
      return 'daughter_in_law';
    case 'parent_in_law':
      return gendered(yGender, 'son_in_law', 'daughter_in_law', 'child_in_law');
    // X is an older sibling of Y's wife: Y is X's younger sister's husband.
    case 'wife_older_brother':
    case 'wife_older_sister':
      return 'younger_sister_husband';
    case 'wife_younger_sibling':
      return 'older_sister_husband';
    case 'husband_older_brother':
    case 'husband_older_sister':
      return 'younger_brother_wife';
    case 'husband_younger_sibling':
      return 'older_brother_wife';
    case 'sibling_in_law':
      return 'sibling_spouse';
    default:
      // Every aunt / uncle, by blood or marriage.
      return 'nephew_niece';
  }
}

export const isKinshipCode = (value: unknown): value is KinshipCode =>
  typeof value === 'string' &&
  (KINSHIP_CODES as readonly string[]).includes(value);

export const isDeclarableCode = (value: unknown): value is DeclarableCode =>
  typeof value === 'string' &&
  (DECLARABLE_CODES as readonly string[]).includes(value);

export { gendered };
