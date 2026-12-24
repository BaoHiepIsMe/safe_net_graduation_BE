import fs from 'node:fs';
import path from 'node:path';
import { isPushMuted, pushCategoryOf } from './push-categories';

describe('push categories', () => {
  it('maps each type to the switch the app shows', () => {
    for (const type of ['sos_alert', 'fall_detected', 'sos_sms_failed']) {
      expect(isPushMuted(type, ['emergency'])).toBe(true);
    }
    for (const type of ['care_recipient_left']) {
      expect(pushCategoryOf(type)).toBe('system');
      expect(isPushMuted(type, ['emergency'])).toBe(false);
      expect(isPushMuted(type, ['system'])).toBe(true);
    }
    expect(pushCategoryOf('reminder_missed')).toBe('reminders');
    expect(pushCategoryOf('geofence_exit')).toBe('location');
    expect(pushCategoryOf('location_signal_lost')).toBe('location');
    expect(pushCategoryOf('reminder')).toBe('reminders');
    expect(pushCategoryOf('message')).toBe('messages');
    expect(pushCategoryOf('sim_balance_low')).toBe('system');
    expect(pushCategoryOf('something_new')).toBe('system');
  });

  it('never mutes calls or requests that need an answer', () => {
    for (const type of [
      'call_incoming',
      'family_join_request',
      'dob_change_requested',
    ]) {
      expect(pushCategoryOf(type)).toBeNull();
      expect(
        isPushMuted(type, [
          'emergency',
          'location',
          'reminders',
          'messages',
          'system',
        ]),
      ).toBe(false);
    }
  });

  it('mutes only the listed categories', () => {
    expect(isPushMuted('reminder', ['reminders'])).toBe(true);
    expect(isPushMuted('reminder', ['messages'])).toBe(false);
    expect(isPushMuted('reminder', null)).toBe(false);
  });
});

describe('muted push categories migration', () => {
  const sql = fs.readFileSync(
    path.join(
      process.cwd(),
      'prisma/migrations/20261218110000_muted_push_categories/migration.sql',
    ),
    'utf8',
  );

  it('adds an empty-by-default list limited to the known categories', () => {
    expect(sql).toContain('ADD COLUMN "muted_push_categories"');
    expect(sql).toContain("NOT NULL DEFAULT '{}'");
    expect(sql).toContain('"user_settings_muted_push_categories_check"');
    for (const c of [
      'emergency',
      'location',
      'reminders',
      'messages',
      'system',
    ]) {
      expect(sql).toContain(`'${c}'`);
    }
  });

  it('is additive', () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/\bUPDATE\b|\bDELETE\b/i);
  });
});
