import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('SOS multi-channel alerts migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261205090000_sos_multichannel_alerts',
      'migration.sql',
    ),
    'utf8',
  );

  it('adds pressedAt, a refinable latest location and keeps the snapshot immutable', () => {
    expect(sql).toContain('ADD COLUMN "pressed_at"');
    expect(sql).toContain('ADD COLUMN "latest_recorded_at"');
    expect(sql).toContain('sos_events_pressed_at_check');
    expect(sql).toContain('sos_events_latest_location_check');
    expect(sql).toContain(
      'OR OLD."pressed_at" IS DISTINCT FROM NEW."pressed_at"',
    );
    expect(sql).toContain('OR OLD."latitude" IS DISTINCT FROM NEW."latitude"');
    expect(sql).toContain(
      'SOS latest location must be newer and the incident active',
    );
    expect(sql).toContain('SOS acknowledgement is set once while active');
  });

  it('logs phone SIM dispatches once per attempt', () => {
    expect(sql).toContain('CREATE TABLE "public"."sos_dispatches"');
    expect(sql).toContain('sos_dispatches_attempt_key');
    expect(sql).toContain(
      'UNIQUE ("sos_event_id", "channel", "kind", "phone", "round")',
    );
    expect(sql).toContain('sos_dispatches_status_check');
  });

  it('records receipt time and one balance check per user and day', () => {
    expect(sql).toContain('ADD COLUMN "received_at"');
    expect(sql).toContain('CREATE TABLE "public"."sim_balance_checks"');
    expect(sql).toContain('sim_balance_checks_user_day_key');
    expect(sql).toContain('notifications_sos_sms_failed_source_check');
    expect(sql).toContain('notifications_sim_balance_source_check');
  });

  it('keeps the new tables backend-only without destructive operations', () => {
    for (const table of ['sos_dispatches', 'sim_balance_checks']) {
      expect(sql).toContain(
        `ALTER TABLE "public"."${table}" FORCE ROW LEVEL SECURITY`,
      );
      expect(sql).toContain(
        `REVOKE ALL ON TABLE "public"."${table}" FROM anon, authenticated`,
      );
    }
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION "public"."enforce_sos_event_update"()',
    );
    expect(sql).not.toMatch(/DROP\s+(TABLE|SCHEMA|COLUMN)/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
  });
});
