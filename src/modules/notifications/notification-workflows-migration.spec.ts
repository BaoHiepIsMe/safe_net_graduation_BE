import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('notification workflows forward migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma/migrations/20261217150000_notification_workflows/migration.sql',
    ),
    'utf8',
  );
  it('uses durable request idempotency, one pending request and constrained decisions', () => {
    expect(sql).toContain('UNIQUE (user_id,client_request_id)');
    expect(sql).toContain("WHERE status = 'pending'");
    expect(sql).toContain('CHECK (minutes = 15)');
    expect(sql).toContain('phone_time_decision_consistency');
  });
  it('protects private requests with foreign keys and no direct client access', () => {
    expect(sql).toContain('REFERENCES public.profiles(id)');
    expect(sql).toContain('REFERENCES public.family_members(id)');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain(
      'REVOKE ALL ON public.phone_time_requests FROM anon,authenticated',
    );
    expect(sql).not.toMatch(/ALTER TABLE.*sos_/i);
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
  });
});
