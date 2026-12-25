import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PASSWORD, TestApi } from './harness';

describe('admin bootstrap (operator script)', () => {
  let api: TestApi;
  let folder: string;
  let host: string;
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [
      join(__dirname, '../../scripts/admin-bootstrap.mjs'),
      ...args.slice(0, 1),
      ...['--env', join(folder, 'env'), '--confirm', host],
      ...['--web', 'https://admin.test.invalid'],
      ...args.slice(1),
    ]);
  const people = [
    ...['one@staff.invalid', 'Người Một'],
    ...['two@staff.invalid', 'Người Hai'],
  ];

  beforeAll(async () => {
    api = await TestApi.start();
    folder = await mkdtemp(join(tmpdir(), 'safenet-bootstrap-'));
    host = new URL(process.env.DATABASE_URL!).host;
    await writeFile(
      join(folder, 'env'),
      `DATABASE_URL=${process.env.DATABASE_URL}\nSUPABASE_URL=${api.auth.url}\nSUPABASE_SERVICE_ROLE_KEY=service\n`,
    );
  }, 60_000);
  afterAll(async () => {
    await api.stop();
    await rm(folder, { recursive: true, force: true });
  });

  it('invites exactly two Super Admins, once', async () => {
    await expect(run('init', ...people.slice(0, 2))).rejects.toThrow(
      /two people/,
    );
    const confirmed = host;
    host = 'elsewhere:5432';
    await expect(run('init', ...people)).rejects.toThrow(/--confirm/);
    host = confirmed;

    const { stdout } = await run('init', ...people);
    const links = [...stdout.matchAll(/accept-invite#([\w-]{43})/g)];
    expect(links).toHaveLength(2);
    expect(
      await api.sql('SELECT role, status FROM admin.staff ORDER BY email'),
    ).toEqual(Array(2).fill({ role: 'super_admin', status: 'invited' }));
    await expect(run('init', ...people)).rejects.toThrow(/already exist/);

    const accepted = await api.browser().post('/admin/auth/invites/accept', {
      token: links[0][1],
      password: PASSWORD,
    });
    expect(accepted.status).toBe(204);
    const browser = api.browser();
    await browser.signIn('one@staff.invalid');
    expect((await browser.get('/admin/me')).body.data).toMatchObject({
      role: 'super_admin',
      sessions: [{ current: true }],
    });
  });

  it('resets a lost authenticator and ends the sessions', async () => {
    const browser = await api.signedIn('support');
    await run('reset-mfa', browser.staff.code);
    expect((await browser.get('/admin/audit')).status).toBe(401);
    const again = await api.browser().password(browser.staff.email);
    expect(again.body.data.step).toBe('enroll');
  });

  it('ends the other sessions of one staff member', async () => {
    const first = await api.signedIn('auditor');
    const second = api.browser();
    await second.signIn(first.staff.email);
    expect((await second.post('/admin/me/sessions/end-others')).status).toBe(
      204,
    );
    expect((await first.get('/admin/me')).status).toBe(401);
    expect((await second.get('/admin/me')).status).toBe(200);
  });
});
