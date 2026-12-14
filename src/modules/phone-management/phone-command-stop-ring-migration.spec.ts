import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261210090000_phone_command_stop_ring/migration.sql',
  ),
  'utf8',
);

describe('Phone command stop_ring migration', () => {
  it('replaces the command type check with one that allows stop_ring', () => {
    expect(sql).toContain('DROP CONSTRAINT "phone_commands_type_check"');
    expect(sql).toContain(
      `CHECK ("command_type" IN ('lock', 'unlock', 'ring', 'stop_ring', 'warning'))`,
    );
  });

  it('touches only the check constraint', () => {
    expect(sql).not.toMatch(/\b(GRANT|REVOKE|POLICY|DROP TABLE)\b/);
  });
});
