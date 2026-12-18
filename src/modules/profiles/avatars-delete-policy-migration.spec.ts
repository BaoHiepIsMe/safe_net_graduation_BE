import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261218090000_avatars_delete_policy/migration.sql',
  ),
  'utf8',
);

describe('Avatars delete policy migration', () => {
  it('lets a signed-in user delete only inside their own avatar folder', () => {
    expect(sql).toContain('CREATE POLICY "avatars_delete_own_folder"');
    expect(sql).toContain('FOR DELETE TO authenticated');
    expect(sql).toContain("bucket_id = 'avatars'");
    expect(sql).toContain('(storage.foldername(name))[1] = auth.uid()::text');
  });

  it('is re-runnable and touches nothing else', () => {
    expect(sql).toContain(
      'DROP POLICY IF EXISTS "avatars_delete_own_folder" ON storage.objects',
    );
    expect(sql).not.toMatch(/\b(ALTER|DROP)\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bTO\s+(anon|public)\b/i);
  });
});
