import { reportSimBalanceSchema, vietnamToday } from './sim-balance.dto';

describe('reportSimBalanceSchema', () => {
  it('accepts measured SIM context and rejects a mismatched time/day', () => {
    const now = new Date();
    const checkedOn = vietnamToday(now).toISOString().slice(0, 10);
    const result = reportSimBalanceSchema.parse({
      checkedOn,
      checkedAt: now.toISOString(),
      simSlot: 1,
      carrierName: 'Viettel',
      ussdCode: '*101#',
    });
    expect(result.checkedAt).toEqual(now);
    expect(result.carrierName).toBe('Viettel');
    for (const extra of [
      { simSlot: -1 },
      { carrierName: 'x'.repeat(65) },
      { ussdCode: 'call me' },
      { checkedAt: new Date(now.getTime() + 86400000).toISOString() },
    ]) {
      expect(() =>
        reportSimBalanceSchema.parse({ checkedOn, ...extra }),
      ).toThrow();
    }
  });
  const today = vietnamToday().toISOString().slice(0, 10);

  it('accepts today with a read amount, a raw reply, or nothing (USSD failed)', () => {
    expect(
      reportSimBalanceSchema.parse({ checkedOn: today, balanceVnd: 12000 }),
    ).toMatchObject({ balanceVnd: 12000 });
    expect(
      reportSimBalanceSchema.parse({ checkedOn: today, ussdText: 'TKC 1d' }),
    ).toMatchObject({ ussdText: 'TKC 1d' });
    expect(
      reportSimBalanceSchema.parse({ checkedOn: today }).checkedOn,
    ).toEqual(new Date(`${today}T00:00:00.000Z`));
  });

  it('rejects other days, both readings at once and spoofed fields', () => {
    for (const body of [
      { checkedOn: '2020-01-01' },
      { checkedOn: today, balanceVnd: 1, ussdText: 'x' },
      { checkedOn: today, balanceVnd: -1 },
      { checkedOn: today, status: 'ok' },
      { checkedOn: today, userId: crypto.randomUUID() },
      { checkedOn: today, ussdText: 'x'.repeat(641) },
    ]) {
      expect(() => reportSimBalanceSchema.parse(body)).toThrow();
    }
  });

  it('computes the Vietnam calendar day', () => {
    expect(vietnamToday(new Date('2026-12-04T18:30:00.000Z'))).toEqual(
      new Date('2026-12-05T00:00:00.000Z'),
    );
  });
});
