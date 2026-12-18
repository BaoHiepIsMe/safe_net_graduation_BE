import {
  phoneAppLimitParamSchema,
  upsertPhoneAppLimitSchema,
} from './phone-app-limit.dto';

const FAMILY = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';

describe('Phone app limit DTOs', () => {
  it('accepts a daily limit, a lock-after time or both', () => {
    for (const body of [
      { dailyLimitMinutes: 60, lockAfter: null },
      { dailyLimitMinutes: null, lockAfter: '20:00' },
      { appName: 'YouTube', dailyLimitMinutes: 45, lockAfter: '21:30' },
    ]) {
      expect(upsertPhoneAppLimitSchema.safeParse(body).success).toBe(true);
    }
  });

  it('rejects an empty limit, bad ranges, bad times and unknown fields', () => {
    for (const body of [
      { dailyLimitMinutes: null, lockAfter: null },
      { dailyLimitMinutes: 0, lockAfter: null },
      { dailyLimitMinutes: 1441, lockAfter: null },
      { dailyLimitMinutes: null, lockAfter: '24:00' },
      { dailyLimitMinutes: 60 },
      { dailyLimitMinutes: 60, lockAfter: null, isActive: false },
    ]) {
      expect(upsertPhoneAppLimitSchema.safeParse(body).success).toBe(false);
    }
  });

  it('accepts Android package names only', () => {
    const parse = (appPackage: string) =>
      phoneAppLimitParamSchema.safeParse({
        familyId: FAMILY,
        memberId: MEMBER,
        appPackage,
      }).success;
    expect(parse('com.google.android.youtube')).toBe(true);
    expect(parse('../etc/passwd')).toBe(false);
    expect(parse('.hidden')).toBe(false);
    expect(parse('a'.repeat(151))).toBe(false);
  });
});
