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
