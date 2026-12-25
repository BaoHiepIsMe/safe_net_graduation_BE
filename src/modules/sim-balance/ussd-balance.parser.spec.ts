import {
  parseBalanceByRegex,
  redactUssdText,
  ussdShape,
} from './ussd-balance.parser';

describe('parseBalanceByRegex', () => {
  it.each([
    ['TKC 12.345d, HSD 31/12/2026. KM1 5.000d', 12345, '2026-12-31'],
    ['TK chinh=8500 VND, HSD:15/01/27', 8500, '2027-01-15'],
    [
      'Tài khoản chính: 125.000 đồng, hạn sử dụng 01-02-2027',
      125000,
      '2027-02-01',
    ],
    ['So du tai khoan la 3,200 dong.', 3200, null],
    ['TKC:0d', 0, null],
  ])('reads %p', (text, balanceVnd, expiresAt) => {
    expect(parseBalanceByRegex(text)).toEqual({ balanceVnd, expiresAt });
  });

  it('returns null when no main balance is stated', () => {
    expect(
      parseBalanceByRegex('Yeu cau cua quy khach dang duoc xu ly'),
    ).toBeNull();
    expect(parseBalanceByRegex('KM1: 20.000d, HSD 01/01/2027')).toBeNull();
  });

  it('ignores an impossible expiry date', () => {
    expect(parseBalanceByRegex('TKC 1.000d HSD 31/02/2027')).toEqual({
      balanceVnd: 1000,
      expiresAt: null,
    });
  });
});

describe('redactUssdText', () => {
  it.each([
    ['TB 0912/345/678', 'TB [SO]'],
    ['TB 09.12.2026 34', 'TB [SO]'],
    ['TB 09-12-20 26 34', 'TB [SO]'],
    ['TK 090.000 31-12-2026', 'TK 090.000 31-12-2026'],
    ['TK 100 000 000 d', 'TK 100 000 000 d'],
    ['TK 0912345678', 'TK [SO]'],
    ['SDT 09.12.20 2634', 'SDT [SO]'],
    ['TB 09/12/2026/34', 'TB [SO]'],
    ['09/12/2026/34', '[SO]'],
    ['Thuê bao: 09-12-2026 34 con 5.000d', 'Thuê bao: [SO] con 5.000d'],
    ['Số điện thoại 09.12.2026.34', 'Số điện thoại [SO]'],
    ['090.000 31-12-2026', '090.000 31-12-2026'],
    ['Con 050.000 01/02/2027.', 'Con 050.000 01/02/2027.'],
    ['TB 09/12/2026 20.000d', 'TB 09/12/2026 20.000d'],
    ['HSD 09/12/2026, TKC 20.000d', 'HSD 09/12/2026, TKC 20.000d'],
    ['SDT 090.123 4567 het han 31/12/2026', 'SDT [SO] het han 31/12/2026'],
  ])('distinguishes numbers from carrier balances in %s', (input, expected) =>
    expect(redactUssdText(input)).toBe(expected),
  );
  it('keeps adjacent balances and expiry dates separate from identifiers', () => {
    expect(redactUssdText('20.000 31-12-2026')).toBe('20.000 31-12-2026');
    expect(redactUssdText('090 123 4567 20.000 31-12-2026 123456789012')).toBe(
      '[SO] 20.000 31-12-2026 [SO]',
    );
    expect(redactUssdText('12345 01/02/26 +84 901 234 567')).toBe(
      '12345 01/02/26 [SO]',
    );
  });

  it('does not combine a date starting in 09 with the following amount', () => {
    expect(redactUssdText('09-12-2026 20.000')).toBe('09-12-2026 20.000');
    expect(redactUssdText('TB +84 (0) 912 345 678 ma 123 456 789')).toBe(
      'TB [SO] ma [SO]',
    );
    expect(redactUssdText('TB +1 202 555 0123')).toBe('TB [SO]');
  });

  it.each([
    ['09 12.03.2026', '[SO]'],
    ['+84 9 12.03.2026', '[SO]'],
    ['ma 1234 5678 9012', 'ma [SO]'],
    ['+1 202 555 0123 20.000 31-12-2026', '[SO] 20.000 31-12-2026'],
  ])(
    'protects separated identifiers while preserving amounts in %s',
    (input, expected) => {
      expect(redactUssdText(input)).toBe(expected);
    },
  );

  it('redacts separated phone numbers before AI parsing', () => {
    expect(redactUssdText('SDT 090.123.4567 hoac +84-901-234-567')).toBe(
      'SDT [SO] hoac [SO]',
    );
  });
  it('removes phone numbers and long codes but keeps amounts', () => {
    expect(
      redactUssdText(
        'TB 0912345678 (+84 912 345 678) TKC 12.345d ma 123456789012',
      ),
    ).toBe('TB [SO] ([SO]) TKC 12.345d ma [SO]');
  });
});

describe('ussdShape', () => {
  it('masks every digit and collapses whitespace', () => {
    expect(ussdShape('  Quy khach con\n12.345 dong, TB 0912345678 ')).toBe(
      'Quy khach con ##.### dong, TB ##########',
    );
    expect(ussdShape('Số dư ２０ đ')).toBe('Số dư ## đ');
  });

  it('caps the shape at 160 characters and drops an empty reply', () => {
    expect(ussdShape('a'.repeat(400))).toHaveLength(160);
    expect(ussdShape('   ')).toBeNull();
  });
});
