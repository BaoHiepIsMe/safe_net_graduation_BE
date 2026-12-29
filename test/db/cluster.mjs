// A throwaway PostgreSQL for tests: its own data folder in the temp directory,
// its own port, synthetic data only. It never reads .env.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const backend = join(here, '..', '..');
export const TEMPLATE = 'safenet_template';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function query(url, sql) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Creates an empty database shaped like a new Supabase project. */
export async function createSupabaseDatabase(cluster, name) {
  await query(cluster.adminUrl('postgres'), `CREATE DATABASE ${name}`);
  await query(
    cluster.adminUrl('postgres'),
    `GRANT ALL ON DATABASE ${name} TO postgres`,
  );
  await query(
    cluster.adminUrl(name),
    await readFile(join(here, 'supabase-stub.sql'), 'utf8'),
  );
}

/** Applies the real migration history with the real Prisma CLI. */
export async function migrate(url) {
  await promisify(execFile)(
    process.execPath,
    [join(backend, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: backend, env: { ...process.env, DATABASE_URL: url } },
  );
}

export async function startCluster({ port } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'safenet-pg-'));
  const listen = port ?? (await freePort());
  const postgres = new EmbeddedPostgres({
    databaseDir: join(directory, 'data'),
    user: 'supabase_admin',
    password: 'test-only',
    port: listen,
    persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    // UTC as on Supabase: Prisma's driver reads raw timestamps as UTC.
    postgresFlags: [
      ...['-c', 'listen_addresses=127.0.0.1'],
      ...['-c', 'fsync=off'],
      ...['-c', 'timezone=UTC'],
    ],
    onLog: () => {},
    onError: () => {},
  });
  await postgres.initialise();
  await postgres.start();
  const url = (user, database) =>
    `postgresql://${user}:test-only@127.0.0.1:${listen}/${database}`;
  const cluster = {
    port: listen,
    /** The connection the API uses. */
    url: (database) => url('postgres', database),
    /** The cluster's superuser, for test set-up only. */
    adminUrl: (database) => url('supabase_admin', database),
    async stop() {
      await postgres.stop();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  await query(
    cluster.adminUrl('postgres'),
    `CREATE ROLE postgres LOGIN CREATEDB CREATEROLE BYPASSRLS PASSWORD 'test-only';
     CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
     CREATE ROLE service_role NOLOGIN BYPASSRLS;
     CREATE ROLE supabase_auth_admin NOLOGIN; CREATE ROLE supabase_storage_admin NOLOGIN;
     GRANT anon, authenticated, service_role, supabase_auth_admin,
       supabase_storage_admin TO postgres;`,
  );
  return cluster;
}

/** A cluster whose [TEMPLATE] database has every migration applied. */
export async function startMigratedCluster(options) {
  const cluster = await startCluster(options);
  try {
    await createSupabaseDatabase(cluster, TEMPLATE);
    await migrate(cluster.url(TEMPLATE));
  } catch (error) {
    await cluster.stop();
    throw error;
  }
  return cluster;
}
