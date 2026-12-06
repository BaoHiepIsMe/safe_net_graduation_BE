import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('Drop legacy role columns migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261206090000_drop_legacy_role_columns',
      'migration.sql',
    ),
    'utf8',
  );

  it('drops both role columns with their check constraints', () => {
    expect(sql).toContain(
      'DROP CONSTRAINT IF EXISTS "profiles_role_supported"',
    );
    expect(sql).toMatch(
      /ALTER TABLE "public"\."profiles"[\s\S]*DROP COLUMN IF EXISTS "role"/,
    );
    expect(sql).toContain(
      'DROP CONSTRAINT IF EXISTS "family_members_role_supported"',
    );
    expect(sql).toMatch(
      /ALTER TABLE "public"\."family_members"[\s\S]*DROP COLUMN IF EXISTS "role"/,
    );
  });

  it('touches nothing else', () => {
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/DELETE\s+FROM|TRUNCATE|UPDATE\s/i);
  });
});
