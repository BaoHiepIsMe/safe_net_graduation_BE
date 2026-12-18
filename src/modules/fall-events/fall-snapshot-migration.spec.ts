import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FALL_SNAPSHOT_BUCKET,
  FALL_SNAPSHOT_MAX_BYTES,
} from './fall-events.constants';

describe('fall snapshot migration', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../prisma/migrations/20261218130000_fall_snapshots/migration.sql',
    ),
    'utf8',
  );

  it('creates a private JPEG-only bucket sized like the upload limit', () => {
    expect(sql).toContain(`'${FALL_SNAPSHOT_BUCKET}'`);
    expect(sql).toMatch(/\bfalse,\s*\n\s*524288,/);
    expect(FALL_SNAPSHOT_MAX_BYTES).toBe(524288);
    expect(sql).toContain("ARRAY['image/jpeg']");
    expect(sql).toContain('ON CONFLICT (id) DO NOTHING');
  });

  it('adds no read policy and changes no table', () => {
    expect(sql).not.toMatch(/CREATE POLICY|GRANT|ALTER TABLE|\bDROP\b/i);
  });
});
