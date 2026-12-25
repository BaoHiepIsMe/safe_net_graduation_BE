import { TestApi } from './harness';

/** What each database role can do, asked from the catalogue itself. */
describe('database rights (real PostgreSQL)', () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await TestApi.start();
  }, 60_000);
  afterAll(() => api.stop());

  it('gives the app’s public keys nothing of the portal', async () => {
    const open = await api.sql(`
      SELECT r.role, n.nspname || '.' || c.relname AS object
      FROM (VALUES ('anon'), ('authenticated')) r(role), pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'v', 'm', 'p', 'S')
        AND (n.nspname = 'admin' OR (n.nspname = 'public' AND c.relname IN
          ('app_ratings', 'support_tickets', 'support_ticket_messages', '_prisma_migrations')))
        AND CASE c.relkind
          WHEN 'S' THEN has_sequence_privilege(r.role, c.oid, 'USAGE,SELECT,UPDATE')
          ELSE has_table_privilege(r.role, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
            OR has_any_column_privilege(r.role, c.oid, 'SELECT,INSERT,UPDATE') END`);
    expect(open).toEqual([]);
    expect(
      await api.sql(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace
        AND (has_function_privilege('anon', p.oid, 'EXECUTE')
          OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))`),
    ).toEqual([]);
    const [schema] =
      await api.sql(`SELECT has_schema_privilege('anon', 'admin', 'USAGE') a,
      has_schema_privilege('authenticated', 'admin', 'USAGE') b`);
    expect(schema).toEqual({ a: false, b: false });
  });

  it('lets the portal’s role reach a fixed list and no private table', async () => {
    const reachable = await api.sql<{ object: string }>(`
      SELECT n.nspname || '.' || c.relname AS object FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relkind IN ('r', 'v', 'm', 'p')
        AND has_schema_privilege('safenet_admin', n.oid, 'USAGE')
        AND (has_table_privilege('safenet_admin', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
          OR has_any_column_privilege('safenet_admin', c.oid, 'SELECT,INSERT,UPDATE'))
      ORDER BY 1`);
    expect(reachable.map((row) => row.object)).toMatchSnapshot();
    expect(
      await api.sql(`SELECT c.relname, a.attname FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        WHERE a.attnum > 0 AND a.attname IN ('user_id', 'auth_subject', 'email', 'token_hash', 'sealed_tokens', 'sealed_comment')
          AND c.relkind = 'r' AND c.relnamespace IN ('admin'::regnamespace, 'public'::regnamespace)
          AND has_column_privilege('safenet_admin', c.oid, a.attnum, 'SELECT')`),
    ).toEqual([]);
  });

  it('keeps every portal table under row level security', async () => {
    expect(
      await api.sql(`SELECT c.relname FROM pg_class c WHERE c.relkind = 'r' AND NOT c.relrowsecurity
        AND (c.relnamespace = 'admin'::regnamespace OR c.oid IN
          ('public.app_ratings'::regclass, 'public.support_tickets'::regclass, 'public.support_ticket_messages'::regclass))`),
    ).toEqual([]);
  });

  it('will not let anyone rewrite the audit', async () => {
    await api.signedIn('auditor');
    for (const statement of [
      "UPDATE admin.audit_logs SET action = 'x'",
      'DELETE FROM admin.audit_logs',
      'TRUNCATE admin.audit_logs',
    ]) {
      await expect(api.sql(statement)).rejects.toThrow(/append-only/);
    }
    await expect(
      api.sql("SELECT admin.purge_audit_logs(now() - interval '89 days')"),
    ).rejects.toThrow(/90 days/);
    // Someone with full control of the server can; the chain then shows it.
    await api.sql('ALTER TABLE admin.audit_logs DISABLE TRIGGER USER');
    await api.sql("UPDATE admin.audit_logs SET result = 'ok' WHERE id = 1");
    await api.sql("UPDATE admin.audit_logs SET action = 'forged' WHERE id = 2");
    await api.sql('ALTER TABLE admin.audit_logs ENABLE TRIGGER USER');
    const [{ id }] = await api.sql(
      'SELECT admin.first_broken_audit_log() AS id',
    );
    expect(Number(id)).toBeLessThanOrEqual(2);
  });
});
