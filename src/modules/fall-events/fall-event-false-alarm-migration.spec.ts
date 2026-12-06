import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261208090000_fall_event_false_alarm/migration.sql',
  ),
  'utf8',
);

describe('fall event false alarm migration', () => {
  it('adds a nullable answer time', () => {
    expect(sql).toMatch(
      /ALTER TABLE "public"\."fall_events"\s+ADD COLUMN "false_alarm_reported_at" TIMESTAMPTZ\(6\);/,
    );
  });

  it('never marks an open fall or one that sent an SOS', () => {
    expect(sql).toContain(`"status" NOT IN ('detected', 'sos_sent')`);
    expect(sql).toContain(`"sos_client_request_id" IS NULL`);
  });

  it('does not touch access rules', () => {
    expect(sql).not.toMatch(/\bGRANT\b|CREATE POLICY|DISABLE ROW LEVEL/i);
  });
});
