import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('Age milestone notifications migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261206100000_age_milestone_notifications',
      'migration.sql',
    ),
    'utf8',
  );

  it('ties each new type to its own source', () => {
    expect(sql).toContain('notifications_member_turning_18_source_check');
    expect(sql).toContain(
      `"related_table" = 'family_member_turning_18' AND "related_id" IS NOT NULL`,
    );
    expect(sql).toContain('notifications_member_turned_18_source_check');
    expect(sql).toContain(
      `"related_table" = 'profile_turned_18' AND "related_id" IS NOT NULL`,
    );
  });

  it('only adds constraints', () => {
    expect(sql).not.toMatch(/DROP|DELETE|UPDATE\s|TRUNCATE/i);
  });
});
