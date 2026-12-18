import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261218100000_reminder_snooze/migration.sql',
  ),
  'utf8',
);

describe('Reminder snooze migration', () => {
  it('adds send_at, backfilled from created_at for existing resends', () => {
    expect(sql).toContain(
      'ADD COLUMN send_at timestamptz(6) NOT NULL DEFAULT now()',
    );
    expect(sql).toContain('SET send_at = created_at');
  });

  it('indexes pending resends by send_at', () => {
    expect(sql).toContain(
      'ON public.reminder_resends(notification_processed_at, send_at)',
    );
  });

  it('leaves grants, policies and tables alone', () => {
    expect(sql).not.toMatch(/\b(GRANT|REVOKE|POLICY|DROP TABLE)\b/);
  });
});
