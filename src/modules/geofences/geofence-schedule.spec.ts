import {
  alertScheduleSchema,
  inAlertWindow,
  scheduleData,
  readSchedule,
} from './geofence-schedule';
import { updateGeofenceSchema } from './dto/geofence.dto';
const rule = {
  type: 'weekdays',
  days: [1, 2, 3, 4, 5],
  start: '07:00',
  end: '17:00',
  timezone: 'Asia/Ho_Chi_Minh',
} as const;
const row = {
  alerts_enabled: true,
  alert_schedule_type: 'always',
  alert_days: [1, 2, 3, 4, 5, 6, 7],
  alert_start_time: new Date('1970-01-01T00:00:00Z'),
  alert_end_time: new Date('1970-01-01T23:59:00Z'),
  alert_timezone: 'Asia/Ho_Chi_Minh',
  ...scheduleData(alertScheduleSchema.parse(rule)),
};
describe('geofence schedules at GPS capture time', () => {
  it.each([
    ['2026-12-14T06:59', false],
    ['2026-12-14T07:00', true],
    ['2026-12-14T17:00', true],
    ['2026-12-14T17:01', false],
    ['2026-12-13T12:30', false],
  ])('%s local time', (stamp, expected) => {
    expect(inAlertWindow(row, new Date(stamp + '+07:00'))).toBe(expected);
  });
  it('round trips the local clock independently of the server time zone', () => {
    expect(readSchedule(row)).toEqual(rule);
    expect(
      inAlertWindow(
        { ...row, alerts_enabled: false },
        new Date('2026-12-14T02:12Z'),
      ),
    ).toBe(false);
    expect(updateGeofenceSchema.parse({ alertsEnabled: true })).toEqual({
      alertsEnabled: true,
    });
  });
  it('assigns the Monday tail to Sunday for overnight custom windows', () => {
    const overnight = {
      ...row,
      ...scheduleData(
        alertScheduleSchema.parse({
          ...rule,
          type: 'custom',
          days: [7],
          start: '22:00',
          end: '06:00',
        }),
      ),
    };
    expect(inAlertWindow(overnight, new Date('2026-12-13T18:00Z'))).toBe(true);
    expect(inAlertWindow(overnight, new Date('2026-12-14T18:00Z'))).toBe(false);
    expect(inAlertWindow(overnight, new Date('2026-12-13T12:00Z'))).toBe(false);
  });
  it.each([
    { days: [] },
    { days: [1, 1] },
    { days: [8] },
    { days: [6, 7] },
    { start: '24:00' },
    { end: '07:00' },
    { timezone: 'Bad/Zone' },
  ])('rejects %j', (bad) => {
    expect(
      updateGeofenceSchema.safeParse({ alertSchedule: { ...rule, ...bad } })
        .success,
    ).toBe(false);
  });
});
