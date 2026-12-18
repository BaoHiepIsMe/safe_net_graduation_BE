import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261219090000_camera_gateway_login/migration.sql',
  ),
  'utf8',
);

describe('Camera gateway login migration', () => {
  it('adds the username and sealed secret together, sealed form only', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "gateway_username"');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "gateway_secret"');
    expect(sql).toContain('"cameras_gateway_login_check"');
    expect(sql).toContain(`LIKE 'v1.%'`);
  });

  it('changes nothing else', () => {
    const statements = sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    expect(statements).not.toMatch(
      /\b(GRANT|REVOKE|POLICY|DROP TABLE|DROP COLUMN)\b/i,
    );
  });
});
