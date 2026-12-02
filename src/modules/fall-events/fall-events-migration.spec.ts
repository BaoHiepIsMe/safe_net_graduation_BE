import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261201090000_fall_event_reports/migration.sql',
  ),
  'utf8',
);

describe('Fall event report migration', () => {
  it('makes a phone report idempotent per member', () => {
    expect(sql).toContain('"client_request_id" UUID');
    expect(sql).toContain('"fall_events_member_request_key"');
    expect(sql).toContain('"member_id", "client_request_id"');
  });

  it('keeps phone and camera sources and the review states', () => {
    expect(sql).toContain("('phone', 'camera')");
    expect(sql).toContain(
      "('detected', 'confirmed_ok', 'sos_sent', 'resolved', 'false_alarm')",
    );
  });

  it('contains no destructive data or schema operations', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|SCHEMA|COLUMN)/i);
    expect(sql).not.toMatch(/TRUNCATE|DELETE\s+FROM|DISABLE\s+ROW\s+LEVEL/i);
  });
});
