import { z } from 'zod';
import { VIETNAM_TIME_ZONE } from '../../common/utils/age.util';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const week = [1, 2, 3, 4, 5, 6, 7];
const presets = {
  always: week,
  daily: week,
  weekdays: week.slice(0, 5),
  weekend: [6, 7],
};

export const alertScheduleSchema = z
  .object({
    type: z.enum(['always', 'daily', 'weekdays', 'weekend', 'custom']),
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    start: time,
    end: time,
    timezone: z
      .string()
      .max(100)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value }).format();
          return true;
        } catch {
          return false;
        }
      })
      .default(VIETNAM_TIME_ZONE),
  })
  .strict()
  .refine(
    (s) =>
      s.start !== s.end &&
      new Set(s.days).size === s.days.length &&
      (s.type === 'custom' ||
        presets[s.type].join() === [...s.days].sort().join()) &&
      (s.type !== 'always' || (s.start === '00:00' && s.end === '23:59')),
    'Check repeat days and start/end times',
  );

export const scheduleSelect = {
  alerts_enabled: true,
  alert_schedule_type: true,
  alert_days: true,
  alert_start_time: true,
  alert_end_time: true,
  alert_timezone: true,
} as const;

type ScheduleRow = {
  alerts_enabled: boolean;
  alert_schedule_type: string;
  alert_days: number[];
  alert_start_time: Date;
  alert_end_time: Date;
  alert_timezone: string;
};

export function scheduleData(s?: z.infer<typeof alertScheduleSchema>) {
  if (!s) return {};
  return {
    alert_schedule_type: s.type,
    alert_days: [...s.days].sort(),
    alert_start_time: new Date('1970-01-01T' + s.start + ':00Z'),
    alert_end_time: new Date('1970-01-01T' + s.end + ':00Z'),
    alert_timezone: s.timezone,
  };
}

export function readSchedule(row: ScheduleRow) {
  return {
    type: row.alert_schedule_type,
    days: row.alert_days,
    start: row.alert_start_time.toISOString().slice(11, 16),
    end: row.alert_end_time.toISOString().slice(11, 16),
    timezone: row.alert_timezone,
  };
}

// ISO weekdays. Both displayed minutes count. After midnight an overnight
// window still belongs to the weekday on which the window opened.
export function inAlertWindow(row: ScheduleRow, recordedAt: Date): boolean {
  if (!row.alerts_enabled) return false;
  if (row.alert_schedule_type === 'always') return true;
  const { start, end, days, timezone } = readSchedule(row);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(recordedAt);
  const part = (key: string) => parts.find((item) => item.type === key)!.value;
  const clock = part('hour') + ':' + part('minute');
  const day =
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(part('weekday')) +
    1;
  if (start < end) return days.includes(day) && clock >= start && clock <= end;
  if (clock >= start) return days.includes(day);
  return clock <= end && days.includes(day === 1 ? 7 : day - 1);
}
