import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('SOS contact relationship migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261218120000_sos_contact_relationship',
      'migration.sql',
    ),
    'utf8',
  ).replace(/\r\n/g, '\n');

  it('adds a nullable relationship limited to the known kinds', () => {
    expect(sql).toContain(
      'ALTER TABLE "public"."sos_contacts"\n  ADD COLUMN "relationship" VARCHAR(20);',
    );
    expect(sql).toContain('sos_contacts_relationship_check');
    expect(sql).toContain(
      "\"relationship\" IN ('family', 'doctor', 'neighbor', 'other')",
    );
    expect(sql).not.toMatch(/NOT NULL/);
  });

  it('is additive only', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|SCHEMA|COLUMN)/i);
    expect(sql).not.toMatch(/\bUPDATE\b|\bDELETE\b/);
  });
});
