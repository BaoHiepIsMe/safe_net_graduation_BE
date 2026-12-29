import { newestBattery } from './newest-battery';

const at = (minute: number) => new Date(Date.UTC(2030, 0, 1, 8, minute));

describe('newestBattery', () => {
  it.each([
    ['a heartbeat after the position wins', 80, 12, at(30), 12],
    ['a position after the heartbeat wins', 80, 12, at(5), 80],
    ['a position without battery uses the phone', null, 12, at(5), 12],
    ['a phone that never reported keeps the position', 80, null, null, 80],
    ['a reading without a time does not win', 80, 12, null, 80],
  ])('%s', (_name, fix, level, time, expected) => {
    expect(
      newestBattery(
        { batteryLevel: fix, recordedAt: at(10) },
        { batteryLevel: level, batteryRecordedAt: time },
      ),
    ).toBe(expected);
  });

  it('keeps the position without a device', () => {
    expect(newestBattery({ batteryLevel: 7, recordedAt: at(0) })).toBe(7);
  });
});
