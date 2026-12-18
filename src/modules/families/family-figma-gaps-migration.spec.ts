import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAMILY_LABELS } from './families.constants';

describe('family Figma gaps migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261217090000_family_figma_gaps',
      'migration.sql',
    ),
    'utf8',
  );

  it('only adds: no table, column or row is dropped or rewritten', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
    expect(sql).not.toMatch(/\bUPDATE\s+"/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM/i);
    expect(sql).not.toMatch(/ALTER\s+COLUMN/i);
    // Every new column is nullable or has a default.
    for (const [, definition] of sql.matchAll(/ADD COLUMN ("[^,;]+)/g)) {
      expect(definition).toMatch(
        /NOT NULL DEFAULT|^"[a-z_]+" (BOOLEAN|VARCHAR\(\d+\))$/,
      );
    }
  });

  it('keeps every old label and phone command, and allows the new ones', () => {
    for (const label of FAMILY_LABELS) expect(sql).toContain(`'${label}'`);
    for (const command of [
      'lock',
      'unlock',
      'ring',
      'stop_ring',
      'warning',
      'locate',
    ]) {
      expect(sql).toContain(`'${command}'`);
    }
  });

  it('keeps approval on for existing families and one main family per user', () => {
    expect(sql).toContain(
      'ADD COLUMN "require_approval" BOOLEAN NOT NULL DEFAULT true',
    );
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "family_members_one_primary_per_user"[\s\S]*WHERE "is_primary"/,
    );
  });
});
