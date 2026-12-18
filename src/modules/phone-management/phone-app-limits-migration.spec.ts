import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261217160000_phone_app_limits/migration.sql',
  ),
  'utf8',
);

describe('Phone app limits migration', () => {
  it('keeps one limit per app for a managed child', () => {
    expect(sql).toContain('CREATE TABLE "public"."phone_app_limits"');
    expect(sql).toContain('phone_app_limits_family_member_package_key');
    expect(sql).toContain('"family_id", "member_id", "app_package"');
  });

  it('requires a daily limit or a lock-after time', () => {
    expect(sql).toContain('phone_app_limits_configuration_check');
    expect(sql).toContain(
      '"daily_limit_minutes" IS NOT NULL OR "lock_after" IS NOT NULL',
    );
    expect(sql).toContain('BETWEEN 1 AND 1440');
  });

  it('binds rows to an accepted minor like phone_rules', () => {
    expect(sql).toContain('trg_phone_app_limit_target_binding');
    expect(sql).toContain('"public"."enforce_phone_target_binding"()');
  });

  it('preserves forced backend-only RLS', () => {
    expect(sql).toContain(
      'ALTER TABLE "public"."phone_app_limits" FORCE ROW LEVEL SECURITY',
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE "public"."phone_app_limits" FROM anon, authenticated',
    );
  });

  it('does not delete data or destructive schema objects', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|SCHEMA|COLUMN|INDEX)/i);
    expect(sql).not.toMatch(/TRUNCATE|DELETE\s+FROM|DISABLE\s+ROW\s+LEVEL/i);
  });
});
