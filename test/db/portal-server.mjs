// The real API on a throwaway database, for the portal's browser tests and
// for trying the portal by hand. Synthetic people only; nothing is pushed,
// what would be mailed is only listed at http://localhost:3198, and .env is
// never read.
//
//   npm run build && node test/db/portal-server.mjs
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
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
  ['hoa.do@staff.invalid', 'Đỗ Hoa', 'super_admin'],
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

// App users: three to act as in the browser tests, and a past to draw.
const people = {};
for (const [name, born] of [
  ['mai', '1990-01-15'],
  ['nam', '1985-06-02'],
  ['ha', '1992-11-20'],
]) {
  people[name] = await auth.createUser({
    email: `${name}@test.invalid`,
    password: PASSWORD,
    user_metadata: { full_name: `Riêng Tư ${name}`, date_of_birth: born },
  });
}
// Mai and Nam have met; Ha is a stranger to both.
await db.query(`
  WITH family AS (
    INSERT INTO families (family_name, owner_user_id)
    VALUES ('Nhà Riêng Tư', '${people.mai}') RETURNING id)
  INSERT INTO family_members (family_id, user_id, family_label, status, can_manage_care)
  SELECT family.id, person::uuid, 'other', 'accepted', true
  FROM family, unnest(ARRAY['${people.mai}', '${people.nam}']) person`);
const past = [5, 4, 5, 3, 5, 4, 2, 5, 4, 1, 5, 4, 3, 5, 5, 4, 2, 5, 4, 5];
for (const [index, stars] of past.entries()) {
  const id = await auth.createUser({
    email: `past${index}@test.invalid`,
    password: PASSWORD,
    user_metadata: { full_name: 'Người Cũ', date_of_birth: '1980-01-01' },
  });
  await db.query(
    "UPDATE profiles SET created_at = now() - $2 * interval '9 days' WHERE id = $1",
    [id, index],
  );
  await db.query(
    `INSERT INTO app_ratings (user_id, stars, highlights, updated_at)
     VALUES ($1, $2, $3, now() - $4 * interval '8 days')`,
    [
      id,
      stars,
      stars > 3 ? ['easyToUse', ...(index % 2 ? ['fastAlerts'] : [])] : [],
      index,
    ],
  );
}
await db.end();

const mails = [];
const mailbox = createServer((_, response) => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(mails));
}).listen(Number(process.env.PORTAL_MAIL_PORT ?? 3198), '127.0.0.1');

const sink = join(backend, 'test', 'db', 'mail-sink.cjs');
const main = join(backend, 'dist/src/main.js');
const api = spawn(process.execPath, ['--require', sink, main], {
  // Not the backend folder: the API must not find its .env.
  cwd: join(backend, 'test', 'db'),
  stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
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
    SMTP_HOST: 'sink.invalid',
    SMTP_USER: 'safenet@sink.invalid',
    SMTP_PASSWORD: 'unused',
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
api.on('message', (mail) => mails.push(mail));
api.stdout.on(
  'data',
  (chunk) => process.env.PORTAL_VERBOSE && process.stdout.write(chunk),
);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  api.kill();
  mailbox.close();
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
console.log('App users: mai, nam and ha @test.invalid');
console.log(`Password: ${PASSWORD}   Authenticator key: ${SECRET}`);
