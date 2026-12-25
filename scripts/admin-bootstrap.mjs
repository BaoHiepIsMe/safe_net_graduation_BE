// Operator's tool for the admin portal's staff, run by hand outside the web.
//
//   node scripts/admin-bootstrap.mjs init      --env <file> --confirm <host> --web <url> <email> <name> <email> <name>
//   node scripts/admin-bootstrap.mjs reinvite  --env <file> --confirm <host> --web <url> <NV-code>
//   node scripts/admin-bootstrap.mjs reset-mfa --env <file> --confirm <host> <NV-code>
//
// The environment file is always named, never assumed, and --confirm must
// repeat its database host, so a real database is never touched by accident.
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { parse } from 'dotenv';
import pg from 'pg';

const INVITE_HOURS = 48;

const fail = (message) => {
  throw new Error(message);
};

async function invite(db, staffId, web) {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    'UPDATE admin.staff_invites SET expires_at = now() WHERE staff_id = $1 AND used_at IS NULL',
    [staffId],
  );
  await db.query(
    `INSERT INTO admin.staff_invites (staff_id, token_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [staffId, createHash('sha256').update(token).digest('hex'), INVITE_HOURS],
  );
  // After the # so that no server ever sees or logs it.
  return `${web.origin}/accept-invite#${token}`;
}

const audit = (db, action, code) =>
  db.query(
    `INSERT INTO admin.audit_logs (action, object_type, object_ref, result)
     VALUES ($1, 'staff', $2, 'ok')`,
    [action, code],
  );

async function staffByCode(db, code, status) {
  const { rows } = await db.query(
    'SELECT id, code, auth_subject FROM admin.staff WHERE code = $1 AND status = $2 FOR UPDATE',
    [code, status],
  );
  return rows[0] ?? fail(`No ${status} staff member has the code ${code}`);
}

const commands = {
  async init({ db, web, args }) {
    const [email1, name1, email2, name2, ...rest] = args;
    if (!name2 || rest.length)
      fail('Give exactly two people: <email> <name> <email> <name>');
    const people = [
      { email: email1.trim().toLowerCase(), name: name1.trim() },
      { email: email2.trim().toLowerCase(), name: name2.trim() },
    ];
    if (people[0].email === people[1].email)
      fail('The two people need different addresses');
    for (const { email, name } of people) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name)
        fail('An address or name is not valid');
    }
    await db.query('LOCK TABLE admin.staff IN EXCLUSIVE MODE');
    const { rowCount } = await db.query('SELECT 1 FROM admin.staff LIMIT 1');
    if (rowCount)
      fail(
        'Staff already exist. New staff are invited in the portal, with a second approver',
      );
    const lines = [];
    for (const { email, name } of people) {
      const { rows } = await db.query(
        `INSERT INTO admin.staff (email, display_name, role) VALUES ($1, $2, 'super_admin')
         RETURNING id, code`,
        [email, name],
      );
      await audit(db, 'staff.bootstrapped', rows[0].code);
      lines.push(`${rows[0].code}  ${await invite(db, rows[0].id, web)}`);
    }
    return [
      `Two Super Admins are invited. Each link works once, for ${INVITE_HOURS} hours.`,
      'Hand each person only their own link, in person or over a channel you trust.',
      ...lines,
    ];
  },

  /** For a link that ran out before it was used. */
  async reinvite({ db, web, args: [code] }) {
    const staff = await staffByCode(db, code, 'invited');
    await audit(db, 'staff.reinvited', staff.code);
    return [`${staff.code}  ${await invite(db, staff.id, web)}`];
  },

  /**
   * After a lost authenticator, once the person has been verified face to
   * face. Their sessions end, and the next sign-in enrols a new one.
   */
  async 'reset-mfa'({ db, env, args: [code] }) {
    const staff = await staffByCode(db, code, 'active');
    await db.query(
      `UPDATE admin.sessions SET ended_at = now(), end_reason = 'staff_changed'
       WHERE staff_id = $1 AND ended_at IS NULL`,
      [staff.id],
    );
    await audit(db, 'staff.mfa_reset', staff.code);
    const { mfa } = createClient(
      env.SUPABASE_URL,
      env.SUPABASE_SERVICE_ROLE_KEY,
      {
        auth: { persistSession: false },
      },
    ).auth.admin;
    const { data, error } = await mfa.listFactors({
      userId: staff.auth_subject,
    });
    if (error) fail('Supabase Auth did not list the authenticators');
    for (const factor of data.factors) {
      const removed = await mfa.deleteFactor({
        id: factor.id,
        userId: staff.auth_subject,
      });
      if (removed.error) fail('Supabase Auth did not remove the authenticator');
    }
    return [`${staff.code} must enrol an authenticator at the next sign-in.`];
  },
};

export async function run(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      env: { type: 'string' },
      confirm: { type: 'string' },
      web: { type: 'string' },
    },
  });
  const [name, ...args] = positionals;
  const command = Object.hasOwn(commands, name ?? '')
    ? commands[name]
    : fail('Use one of: init, reinvite, reset-mfa');
  if (!values.env) fail('Name the environment file with --env');
  const env = parse(await readFile(values.env));
  const url =
    env.ADMIN_DATABASE_URL ||
    env.DATABASE_URL ||
    fail('DATABASE_URL is missing');
  const { host } = new URL(url);
  if (values.confirm !== host)
    fail(
      `This would change the database at ${host}. Repeat it with --confirm to go on`,
    );
  if (name !== 'reset-mfa' && !values.web)
    fail('Give the address of the portal with --web');
  const web = values.web && new URL(values.web);

  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('BEGIN');
    const lines = await command({ db, env, web, args });
    await db.query('COMMIT');
    return lines;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}

if (process.argv[1]?.endsWith('admin-bootstrap.mjs')) {
  run(process.argv.slice(2)).then(
    (lines) => console.log(lines.join('\n')),
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
