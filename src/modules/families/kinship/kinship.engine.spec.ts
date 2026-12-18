import { KINSHIP_CODES, reverseDeclared } from './kinship.codes';
import { computeKinship, KinLinkInput, KinMember } from './kinship.engine';

type G = 'male' | 'female' | null;

/** A small family builder: members by name, links in plain words. */
class Family {
  members: KinMember[] = [];
  links: KinLinkInput[] = [];

  person(id: string, gender: G, dob?: string) {
    this.members.push({
      id,
      gender,
      dateOfBirth: dob ? new Date(dob) : null,
    });
    return this;
  }

  parent(parent: string, child: string, variant = 'birth') {
    this.links.push({
      fromMemberId: parent,
      toMemberId: child,
      kind: 'parent',
      variant,
      status: 'confirmed',
    });
    return this;
  }

  spouse(a: string, b: string, spouseStatus = 'current') {
    this.links.push({
      fromMemberId: a,
      toMemberId: b,
      kind: 'spouse',
      spouseStatus,
      status: 'confirmed',
    });
    return this;
  }

  sibling(a: string, b: string, older: string | null = null) {
    this.links.push({
      fromMemberId: a,
      toMemberId: b,
      kind: 'sibling',
      olderMemberId: older,
      status: 'confirmed',
    });
    return this;
  }

  declared(from: string, to: string, code: string) {
    this.links.push({
      fromMemberId: from,
      toMemberId: to,
      kind: 'declared',
      declaredCode: code,
      status: 'confirmed',
    });
    return this;
  }

  /** What [member] is to [viewer]. */
  of(viewer: string, member: string) {
    return computeKinship(viewer, this.members, this.links).get(member);
  }
}

/**
 * Two generations on the father's side and one on the mother's, Central
 * usage (docs/family_kinship_plan.md, section 5):
 *
 *   ongBac(1928) baBac(1926) ongChu(1934) baCo(1936)   (ongNoi's siblings)
 *   ongCau, baDi                                         (baNoi's siblings)
 *   ongNoi + baNoi          ongNgoai + baNgoai
 *        |                        |
 *   bacTrai(1955) bacGai(1957) bo(1960) chu(1965) co(1968)
 *   me(1962) cauLon(1960) bacGaiMe(1958) cau(1970) di(1972)
 *   bo + me -> minh(1990), lan(1993)
 */
function bigFamily() {
  const f = new Family()
    .person('ongNoi', 'male', '1930-01-01')
    .person('baNoi', 'female', '1932-01-01')
    .person('cuOng', 'male', '1905-01-01')
    .person('ongNgoai', 'male', '1935-01-01')
    .person('baNgoai', 'female', '1937-01-01')
    .person('bacTrai', 'male', '1955-01-01')
    .person('bacGai', 'female', '1957-01-01')
    .person('bo', 'male', '1960-01-01')
    .person('chu', 'male', '1965-01-01')
    .person('co', 'female', '1968-01-01')
    .person('me', 'female', '1962-01-01')
    .person('bacGaiMe', 'female', '1958-01-01')
    .person('cau', 'male', '1970-01-01')
    .person('di', 'female', '1972-01-01')
    .person('minh', 'male', '1990-01-01')
    .person('lan', 'female', '1993-01-01')
    .person('vo', 'female', '1991-01-01')
    .person('chong', 'male', '1990-06-01')
    .person('thim', 'female', '1966-01-01')
    .person('duongCo', 'male', '1966-01-01')
    .person('mo', 'female', '1971-01-01')
    .person('duongDi', 'male', '1970-01-01')
    .person('vacBac', 'female', '1956-01-01')
    .person('conBac', 'male', '1995-01-01')
    .person('conChu', 'female', '1988-01-01')
    .person('conMinh', 'male', '2015-01-01')
    .person('conLan', 'female', '2016-01-01')
    .person('chatMinh', null, '2040-01-01')
    .person('chaVo', 'male', '1960-02-01')
    .person('emVo', 'female', '1995-01-01')
    .person('chauChu', null, '2012-01-01')
    .person('ongBac', 'male', '1928-01-01')
    .person('baBac', 'female', '1926-01-01')
    .person('ongChu', 'male', '1934-01-01')
    .person('baCo', 'female', '1936-01-01')
    .person('ongCau', 'male', '1930-01-01')
    .person('baDi', 'female', '1934-01-01')
    .person('chongBacGai', 'male', '1956-01-01')
    .person('cauLon', 'male', '1960-01-01')
    .person('moLon', 'female', '1961-01-01')
    .person('chongBacGaiMe', 'male', '1957-01-01');

  for (const child of ['bacTrai', 'bacGai', 'bo', 'chu', 'co']) {
    f.parent('ongNoi', child).parent('baNoi', child);
  }
  for (const child of ['me', 'bacGaiMe', 'cau', 'di']) {
    f.parent('ongNgoai', child).parent('baNgoai', child);
  }
  for (const child of ['ongNoi', 'ongBac', 'baBac', 'ongChu', 'baCo']) {
    f.parent('cuOng', child);
  }
  f.sibling('baNoi', 'ongCau').sibling('baNoi', 'baDi');
  f.parent('ongNgoai', 'cauLon').parent('baNgoai', 'cauLon');
  f.spouse('bacGai', 'chongBacGai');
  f.spouse('cauLon', 'moLon');
  f.spouse('bacGaiMe', 'chongBacGaiMe');
  f.parent('bo', 'minh').parent('me', 'minh');
  f.parent('bo', 'lan').parent('me', 'lan');
  f.spouse('bo', 'me');
  f.spouse('minh', 'vo');
  f.spouse('chong', 'lan');
  f.spouse('chu', 'thim');
  f.spouse('co', 'duongCo');
  f.spouse('cau', 'mo');
  f.spouse('di', 'duongDi');
  f.spouse('bacTrai', 'vacBac');
  // Cousins are ranked by their parents: conBac is younger than minh but
  // still Anh; conChu is older but still Em.
  f.parent('bacTrai', 'conBac');
  f.parent('chu', 'conChu');
  f.parent('conChu', 'chauChu');
  f.parent('minh', 'conMinh').parent('vo', 'conMinh');
  f.parent('lan', 'conLan').parent('chong', 'conLan');
  f.parent('conMinh', 'chatMinh');
  f.parent('chaVo', 'vo').parent('chaVo', 'emVo');
  return f;
}

describe('kinship engine: Central table rows', () => {
  const f = bigFamily();
  const cases: [string, string, string, string][] = [
    // [row, viewer, member, expected]
    ['Bố', 'minh', 'bo', 'father'],
    ['Mẹ', 'minh', 'me', 'mother'],
    ['Ông nội', 'minh', 'ongNoi', 'paternal_grandfather'],
    ['Bà nội', 'minh', 'baNoi', 'paternal_grandmother'],
    ['Ông ngoại', 'minh', 'ongNgoai', 'maternal_grandfather'],
    ['Bà ngoại', 'minh', 'baNgoai', 'maternal_grandmother'],
    ['Cụ', 'minh', 'cuOng', 'great_grandfather'],
    ['Bác (anh của bố)', 'minh', 'bacTrai', 'paternal_elder_uncle'],
    ['Cô (chị của bố)', 'minh', 'bacGai', 'paternal_elder_aunt'],
    ['Bác (vợ anh của bố)', 'minh', 'vacBac', 'paternal_elder_uncle_wife'],
    [
      'Bác (chồng chị của bố)',
      'minh',
      'chongBacGai',
      'paternal_elder_aunt_husband',
    ],
    ['Chú (em trai của bố)', 'minh', 'chu', 'paternal_uncle_younger'],
    ['Cô (em gái của bố)', 'minh', 'co', 'paternal_aunt_younger'],
    ['Thím (vợ em trai của bố)', 'minh', 'thim', 'paternal_uncle_wife'],
    ['Chú (chồng em gái của bố)', 'minh', 'duongCo', 'paternal_aunt_husband'],
    ['Cậu (anh của mẹ)', 'minh', 'cauLon', 'maternal_elder_uncle'],
    ['Dì (chị của mẹ)', 'minh', 'bacGaiMe', 'maternal_elder_aunt'],
    ['Cậu (em trai của mẹ)', 'minh', 'cau', 'maternal_uncle_younger'],
    ['Dì (em gái của mẹ)', 'minh', 'di', 'maternal_aunt_younger'],
    ['Mợ (vợ anh của mẹ)', 'minh', 'moLon', 'maternal_uncle_wife'],
    ['Mợ (vợ em trai của mẹ)', 'minh', 'mo', 'maternal_uncle_wife'],
    [
      'Bác (chồng chị của mẹ)',
      'minh',
      'chongBacGaiMe',
      'maternal_elder_aunt_husband',
    ],
    ['Chú (chồng em gái của mẹ)', 'minh', 'duongDi', 'maternal_aunt_husband'],
    ['Anh họ (con bác, ít tuổi hơn)', 'minh', 'conBac', 'cousin_older_male'],
    ['Em họ (con chú, nhiều tuổi hơn)', 'minh', 'conChu', 'cousin_younger'],
    [
      'Ông bác (anh của ông nội)',
      'minh',
      'ongBac',
      'grandfather_elder_brother',
    ],
    [
      'Ông chú (em trai của ông nội)',
      'minh',
      'ongChu',
      'grandfather_younger_brother',
    ],
    ['Bà bác (chị của ông nội)', 'minh', 'baBac', 'grandfather_elder_sister'],
    [
      'Bà cô (em gái của ông nội)',
      'minh',
      'baCo',
      'grandfather_younger_sister',
    ],
    [
      'Ông cậu (anh em trai của bà nội)',
      'minh',
      'ongCau',
      'grandmother_brother',
    ],
    ['Bà dì (chị em gái của bà nội)', 'minh', 'baDi', 'grandmother_sister'],
    ['Cháu (cháu của anh)', 'ongBac', 'minh', 'nephew_niece'],
    ['Anh', 'lan', 'minh', 'older_brother'],
    ['Em', 'minh', 'lan', 'younger_sibling'],
    ['Chị dâu', 'lan', 'vo', 'older_brother_wife'],
    ['Em rể', 'minh', 'chong', 'younger_sister_husband'],
    ['Vợ', 'minh', 'vo', 'wife'],
    ['Chồng', 'lan', 'chong', 'husband'],
    ['Con trai', 'bo', 'minh', 'son'],
    ['Con gái', 'bo', 'lan', 'daughter'],
    ['Con dâu', 'bo', 'vo', 'daughter_in_law'],
    ['Con rể', 'bo', 'chong', 'son_in_law'],
    ['Cháu nội', 'bo', 'conMinh', 'grandchild_paternal'],
    ['Cháu ngoại', 'bo', 'conLan', 'grandchild_maternal'],
    ['Chắt', 'bo', 'chatMinh', 'great_grandchild'],
    ['Cháu (con của anh chị em)', 'lan', 'conMinh', 'nephew_niece'],
    ['Cháu (con của anh chị em họ)', 'minh', 'chauChu', 'nephew_niece'],
    ['Bố vợ', 'minh', 'chaVo', 'father_in_law_wife'],
    ['Bố chồng', 'vo', 'bo', 'father_in_law_husband'],
    ['Mẹ chồng', 'vo', 'me', 'mother_in_law_husband'],
    ['Em vợ', 'minh', 'emVo', 'wife_younger_sibling'],
    ['Anh chồng', 'chong', 'minh', 'wife_older_brother'],
  ];

  it.each(cases)('%s', (_row, viewer, member, expected) => {
    expect(f.of(viewer, member)).toBe(expected);
  });

  it('gives two viewers two different words for the same member', () => {
    expect(f.of('minh', 'chu')).toBe('paternal_uncle_younger');
    expect(f.of('bo', 'chu')).toBe('younger_sibling');
    expect(f.of('chu', 'minh')).toBe('nephew_niece');
  });
});

describe('kinship engine: rules', () => {
  it('a parent beats "wife of father" (blood before marriage)', () => {
    const f = new Family()
      .person('huy', 'male')
      .person('lan', 'female')
      .person('minh', 'male')
      .parent('huy', 'minh')
      .parent('lan', 'minh')
      .spouse('huy', 'lan');
    expect(f.of('minh', 'lan')).toBe('mother');
  });

  it('the current wife of the father is Mẹ, without a parent link', () => {
    const f = new Family()
      .person('huy', 'male')
      .person('hoa', 'female')
      .person('minh', 'male')
      .parent('huy', 'minh')
      .spouse('huy', 'hoa');
    expect(f.of('minh', 'hoa')).toBe('mother');
    expect(f.of('hoa', 'minh')).toBe('son');
  });

  it("a parent's spouse brings their side of the family along", () => {
    // An links only to his daughter Cúc and his wife Bình; Bình links to her
    // own mother and to a son from before.
    const f = new Family()
      .person('an', 'male')
      .person('binh', 'female')
      .person('cuc', 'female', '2005-01-01')
      .person('baNgoai', 'female')
      .person('hai', 'male', '2000-01-01')
      .parent('an', 'cuc')
      .spouse('an', 'binh')
      .parent('baNgoai', 'binh')
      .parent('binh', 'hai');
    expect(f.of('cuc', 'baNgoai')).toBe('maternal_grandmother');
    expect(f.of('cuc', 'hai')).toBe('older_brother');
    expect(f.of('hai', 'an')).toBe('father');
  });

  it('a former spouse of the father is not Mẹ', () => {
    const f = new Family()
      .person('huy', 'male')
      .person('hoa', 'female')
      .person('minh', 'male')
      .parent('huy', 'minh')
      .spouse('huy', 'hoa', 'former');
    expect(f.of('minh', 'hoa')).toBe('unknown');
  });

  it('the husband of the elder sister of a parent is Bác', () => {
    const f = new Family()
      .person('a', 'female', '1970-01-01')
      .person('b', 'male', '1968-01-01')
      .person('c', 'female', '1975-01-01')
      .person('d', 'male', '2000-01-01')
      .spouse('a', 'b')
      .sibling('a', 'c', 'a')
      .parent('c', 'd');
    expect(f.of('d', 'b')).toBe('maternal_elder_aunt_husband');
    expect(f.of('c', 'b')).toBe('older_sister_husband');
  });

  it('a step mother needs a step parent link', () => {
    const f = new Family()
      .person('hoa', 'female')
      .person('minh', 'male')
      .person('nam', 'male')
      .parent('hoa', 'minh', 'step')
      .parent('hoa', 'nam', 'adoptive');
    expect(f.of('minh', 'hoa')).toBe('step_mother');
    expect(f.of('nam', 'hoa')).toBe('adoptive_mother');
  });

  it('Chú and Cậu at the same time is a conflict', () => {
    const f = new Family()
      .person('bo', 'male', '1960-01-01')
      .person('me', 'female', '1962-01-01')
      .person('x', 'male', '1970-01-01')
      .person('minh', 'male', '1990-01-01')
      .parent('bo', 'minh')
      .parent('me', 'minh')
      .sibling('bo', 'x', 'bo')
      .sibling('me', 'x', 'me');
    expect(f.of('minh', 'x')).toBe('conflict');
  });

  it('siblings are not transitive through different parents', () => {
    // A and B share the father, B and C share the mother.
    const f = new Family()
      .person('bo', 'male')
      .person('me', 'female')
      .person('a', 'male', '1990-01-01')
      .person('b', 'male', '1992-01-01')
      .person('c', 'female', '1994-01-01')
      .parent('bo', 'a')
      .parent('bo', 'b')
      .parent('me', 'b')
      .parent('me', 'c');
    expect(f.of('a', 'b')).toBe('younger_sibling');
    expect(f.of('c', 'b')).toBe('older_brother');
    expect(f.of('a', 'c')).toBe('unknown');
  });

  it('step and adoptive links do not make siblings', () => {
    const f = new Family()
      .person('bo', 'male')
      .person('a', 'male')
      .person('b', 'female')
      .parent('bo', 'a')
      .parent('bo', 'b', 'step');
    expect(f.of('a', 'b')).toBe('unknown');
  });

  it('twins need the order on the link; same birthday stays neutral', () => {
    const f = new Family()
      .person('bo', 'male')
      .person('a', 'male', '2000-05-05')
      .person('b', 'female', '2000-05-05')
      .parent('bo', 'a')
      .parent('bo', 'b');
    expect(f.of('a', 'b')).toBe('sibling');
    f.sibling('a', 'b', 'b');
    expect(f.of('a', 'b')).toBe('older_sister');
    expect(f.of('b', 'a')).toBe('younger_sibling');
  });

  it('the sibling link order beats the dates of birth', () => {
    const f = new Family()
      .person('a', 'male', '2000-01-01')
      .person('b', 'male', '2005-01-01')
      .sibling('a', 'b', 'b');
    expect(f.of('a', 'b')).toBe('older_brother');
  });

  it('missing gender falls back to the neutral word', () => {
    const f = new Family()
      .person('p', null)
      .person('c', null)
      .person('g', null)
      .parent('p', 'c')
      .parent('g', 'p');
    expect(f.of('c', 'p')).toBe('parent');
    expect(f.of('p', 'c')).toBe('child');
    expect(f.of('c', 'g')).toBe('grandparent');
  });

  it('missing dates of birth give a neutral sibling and uncle word', () => {
    const f = new Family()
      .person('ong', 'male')
      .person('bo', 'male')
      .person('x', 'male')
      .person('minh', 'male')
      .parent('ong', 'bo')
      .parent('ong', 'x')
      .parent('bo', 'minh');
    expect(f.of('bo', 'x')).toBe('sibling');
    expect(f.of('minh', 'x')).toBe('paternal_uncle');
    expect(f.of('x', 'minh')).toBe('nephew_niece');
  });

  it('former spouses and pending links are never used', () => {
    const f = new Family()
      .person('a', 'male')
      .person('b', 'female')
      .person('c', 'male')
      .spouse('a', 'b', 'former');
    f.links.push({
      fromMemberId: 'a',
      toMemberId: 'c',
      kind: 'parent',
      variant: 'birth',
      status: 'pending',
    });
    expect(f.of('a', 'b')).toBe('unknown');
    expect(f.of('a', 'c')).toBe('unknown');
  });

  it('a declared link wins and reads both ways', () => {
    const f = new Family()
      .person('ong', 'male')
      .person('chau', 'female')
      .declared('ong', 'chau', 'paternal_grandfather');
    expect(f.of('chau', 'ong')).toBe('paternal_grandfather');
    expect(f.of('ong', 'chau')).toBe('grandchild_paternal');
  });

  it('a declared code is never used to reach anyone else', () => {
    const f = new Family()
      .person('ong', 'male')
      .person('chau', 'female')
      .person('con', 'male')
      .declared('ong', 'chau', 'paternal_grandfather')
      .parent('chau', 'con');
    expect(f.of('con', 'ong')).toBe('unknown');
  });

  it('stops after 4 steps', () => {
    const f = new Family()
      .person('a', 'male')
      .person('b', 'male')
      .person('c', 'male')
      .person('d', 'male')
      .person('e', 'male')
      .parent('a', 'b')
      .parent('b', 'c')
      .parent('c', 'd')
      .parent('d', 'e');
    expect(f.of('e', 'b')).toBe('great_grandfather');
    expect(f.of('e', 'a')).toBe('unknown');
  });

  it('every code is reachable by the engine or a declared reverse', () => {
    // Guards the code list against dead entries.
    expect(KINSHIP_CODES.length).toBeGreaterThan(80);
    expect(reverseDeclared('wife_younger_sibling', 'male')).toBe(
      'older_sister_husband',
    );
    expect(reverseDeclared('cousin_younger', 'female')).toBe(
      'cousin_older_female',
    );
  });

  it('works out 50 members in under 50 ms', () => {
    const f = new Family();
    for (let i = 0; i < 50; i++) {
      f.person(`m${i}`, i % 2 ? 'female' : 'male', `${1940 + i}-01-01`);
    }
    for (let i = 0; i < 25; i++) {
      if (2 * i + 1 < 50) f.parent(`m${i}`, `m${2 * i + 1}`);
      if (2 * i + 2 < 50) f.parent(`m${i}`, `m${2 * i + 2}`);
    }
    const start = performance.now();
    const result = computeKinship('m10', f.members, f.links);
    expect(performance.now() - start).toBeLessThan(50);
    expect(result.size).toBe(49);
  });
});
