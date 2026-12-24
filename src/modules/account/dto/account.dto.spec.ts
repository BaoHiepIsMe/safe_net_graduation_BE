import {
  accountDeletionSchema,
  confirmContactChangeSchema,
  contactChangeSchema,
} from './account.dto';

describe('account DTOs', () => {
  it('normalises the new contact and matches it to its channel', () => {
    expect(
      contactChangeSchema.parse({
        channel: 'email',
        value: ' New@SafeNet.vn ',
        password: 'x',
      }),
    ).toMatchObject({ value: 'new@safenet.vn' });
    for (const input of [
      { channel: 'phone', value: 'new@safenet.vn', password: 'x' },
      { channel: 'email', value: '+84912345678', password: 'x' },
      { channel: 'email', value: 'a@b.vn' },
      { channel: 'email', value: 'a@b.vn', password: 'x', userId: 'u2' },
    ]) {
      expect(contactChangeSchema.safeParse(input).success).toBe(false);
    }
  });

  it('takes exactly six digits as a code', () => {
    const parse = (code: string) =>
      confirmContactChangeSchema.safeParse({
        channel: 'phone',
        value: '+84912345678',
        code,
      }).success;
    expect(parse('012345')).toBe(true);
    for (const code of ['12345', '1234567', '12a456', '']) {
      expect(parse(code)).toBe(false);
    }
  });

  it('needs the password to delete, and only knows the listed reasons', () => {
    expect(accountDeletionSchema.safeParse({ password: 'x' }).success).toBe(
      true,
    );
    expect(accountDeletionSchema.safeParse({}).success).toBe(false);
    expect(
      accountDeletionSchema.safeParse({ password: 'x', reason: 'abc' }).success,
    ).toBe(false);
  });
});
