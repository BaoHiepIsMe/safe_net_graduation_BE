import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261207090000_notification_delivery_retry/migration.sql',
  ),
  'utf8',
);

describe('notification delivery retry migration', () => {
  it('adds next_attempt_at with a grace default for the inline attempt', () => {
    expect(sql).toMatch(
      /ADD COLUMN "next_attempt_at" TIMESTAMPTZ\(6\)\s+DEFAULT \(now\(\) \+ '00:02:00'::interval\)/,
    );
  });

  it('makes old pending rows due and clears finished ones', () => {
    expect(sql).toContain(
      `SET "next_attempt_at" = CASE WHEN "status" = 'pending' THEN now() END`,
    );
  });

  it('only pending rows have a next attempt, indexed for the sweep', () => {
    expect(sql).toContain(
      `CHECK ("status" = 'pending' OR "next_attempt_at" IS NULL)`,
    );
    expect(sql).toMatch(
      /CREATE INDEX "idx_notification_deliveries_due"\s+ON "public"\."notification_deliveries"\("status", "next_attempt_at"\)/,
    );
  });
});
