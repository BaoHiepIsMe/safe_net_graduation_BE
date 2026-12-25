// The real API on a throwaway database, for the portal's browser tests and
// for trying the portal by hand. Synthetic people only; nothing is mailed or
// pushed, and .env is never read.
//
//   npm run build && node test/db/portal-server.mjs
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startMigratedCluster, TEMPLATE } from './cluster.mjs';

const { startFakeGoTrue } = createRequire(import.meta.url)('./fake-gotrue.cjs');
const backend = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env.PORTAL_API_PORT ?? 3100);
export const PASSWORD = 'Test-only-password-1';

/** One fixed secret, so a test or a person can compute the codes. */
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const staff = [
  ['an.nguyen@staff.invalid', 'Nguyễn An', 'super_admin'],
  ['binh.tran@staff.invalid', 'Trần Bình', 'super_admin'],
  ['chi.le@staff.invalid', 'Lê Chi', 'support'],
  ['dung.pham@staff.invalid', 'Phạm Dũng', 'security'],
  ['giang.vo@staff.invalid', 'Võ Giang', 'auditor'],
];

const cluster = await startMigratedCluster();
const url = cluster.url(TEMPLATE);
const auth = await startFakeGoTrue(url, {
  port: Number(process.env.PORTAL_AUTH_PORT ?? 3199),
});
const db = new pg.Client({ connectionString: url });
await db.connect();
for (const [email, name, role] of staff) {
  const id = await auth.createUser({ email, password: PASSWORD });
  await db.query(
    "UPDATE profiles SET account_status = 'staff', email = NULL, full_name = NULL WHERE id = $1",
    [id],
  );
  await db.query(
    `INSERT INTO admin.staff (email, display_name, role, status, auth_subject, activated_at)
     VALUES ($1, $2, $3, 'active', $4, now())`,
    [email, name, role, id],
  );
  // Super Admin An starts without an authenticator, to test enrolling one.
  if (email.startsWith('an.')) continue;
  await db.query(
    `INSERT INTO auth.mfa_factors (user_id, friendly_name, factor_type, status, secret)
     VALUES ($1, 'test', 'totp', 'verified', $2)`,
    [id, SECRET],
  );
}
await db.end();

const api = spawn(process.execPath, [join(backend, 'dist/src/main.js')], {
  // Not the backend folder: the API must not find its .env.
  cwd: join(backend, 'test', 'db'),
  stdio: ['ignore', 'pipe', 'inherit'],
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    NODE_ENV: 'test',
    PORT: String(port),
    DATABASE_URL: url,
    DIRECT_URL: '',
    ADMIN_DATABASE_URL: '',
    SUPABASE_URL: auth.url,
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    FIREBASE_PROJECT_ID: '',
    FIREBASE_CLIENT_EMAIL: '',
    FIREBASE_PRIVATE_KEY: '',
    GEMINI_API_KEY: '',
    SINGLE_DEVICE_LOGIN: 'false',
    THROTTLE_LIMIT: '100000',
    SUPPORT_EMAIL: '',
    ADMIN_PORTAL_ENABLED: 'true',
    ADMIN_WEB_ORIGINS: 'http://localhost:5173',
    ADMIN_DATA_KEY: randomBytes(32).toString('base64'),
    RATING_MIN_AGE: '18',
  },
});
api.stdout.on(
  'data',
  (chunk) => process.env.PORTAL_VERBOSE && process.stdout.write(chunk),
);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  api.kill();
  await auth.stop().catch(() => undefined);
  await cluster.stop().catch(() => undefined);
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
api.on('exit', () => void stop());
process.stdin.resume();
process.stdin.on('end', () => void stop());
console.log(`Portal API: http://localhost:${port}/api/v1`);
console.log(
  `Staff: ${staff.map(([email, , role]) => `${email} (${role})`).join(', ')}`,
);
console.log(`Password: ${PASSWORD}   Authenticator key: ${SECRET}`);
