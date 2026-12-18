import { sosAlertMessage } from './sos-alert-message';

describe('sosAlertMessage', () => {
  const triggeredAt = new Date('2026-12-04T03:20:00.000Z');

  it('stays short when the SOS arrived right away', () => {
    expect(sosAlertMessage('An', null, triggeredAt)).toBe('An cần trợ giúp.');
    expect(
      sosAlertMessage('An', new Date('2026-12-04T03:19:30.000Z'), triggeredAt),
    ).toBe('An cần trợ giúp.');
  });

  it('says when a late SOS was pressed, in Vietnam time', () => {
    expect(sosAlertMessage('An', null, triggeredAt, true)).toBe(
      'An needs help.',
    );
    expect(
      sosAlertMessage(
        'An',
        new Date('2026-12-04T03:05:00.000Z'),
        triggeredAt,
        true,
      ),
    ).toBe(
      'An needs help (SOS pressed at 10:05, delayed due to loss of connection).',
    );
    expect(
      sosAlertMessage('An', new Date('2026-12-04T03:05:00.000Z'), triggeredAt),
    ).toBe('An cần trợ giúp (bấm SOS lúc 10:05, gửi trễ do mất mạng).');
  });
});
