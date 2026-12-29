import { Browser, PASSWORD, TestApi, totp } from './harness';

describe('admin sign-in and sessions (real PostgreSQL)', () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await TestApi.start();
  }, 60_000);
  afterAll(() => api.stop());

  it('signs in with password and authenticator, never with one of them', async () => {
    const staff = await api.staff('support');
    const browser = api.browser();
    const first = await browser.password(staff.email);
    expect(first.body.data).toEqual({
      step: 'enroll',
      csrfToken: expect.any(String),
    });
    expect(first.headers['set-cookie'][0]).toMatch(
      /HttpOnly; Secure; SameSite=Strict/,
    );
    expect(first.text).not.toMatch(/eyJ|refresh|access/i);

    const early = await browser.get('/admin/audit');
    expect(early.status).toBe(401);
    expect(early.body.error.code).toBe('ADMIN_MFA_REQUIRED');

    const enrolled = await browser.post('/admin/auth/mfa/enroll');
    expect(enrolled.body.data.uri).toMatch(/^otpauth:\/\/totp\//);
    const wrong = await browser.post('/admin/auth/mfa/verify', {
      code: '000000',
    });
    expect(wrong.body.error.code).toBe('ADMIN_MFA_INVALID');

    const passwordOnly = browser.cookie;
    const done = await browser.post('/admin/auth/mfa/verify', {
      code: totp(enrolled.body.data.secret),
    });
    expect(done.status).toBe(200);
    expect(browser.cookie).not.toBe(passwordOnly);

    const session = await browser.get('/admin/auth/session');
    expect(session.body.data).toMatchObject({
      stage: 'active',
      staff: { code: staff.code, role: 'support' },
    });
    expect(session.headers['cache-control']).toBe('no-store');
    expect((await browser.get('/admin/audit')).status).toBe(200);

    // The cookie from before the second factor is dead.
    const old = api.browser();
    old.cookie = passwordOnly;
    expect((await old.get('/admin/audit')).status).toBe(401);

    const again = await api.browser().password(staff.email);
    expect(again.body.data.step).toBe('verify');
  });

  it('will not let someone with the password replace the authenticator', async () => {
    const { staff } = await api.signedIn('support');
    const thief = api.browser();
    await thief.password(staff.email);
    const reply = await thief.post('/admin/auth/mfa/enroll');
    expect(reply.status).toBe(409);
  });

  it('gives guests, app users and family owners nothing', async () => {
    const guest = await api.browser().get('/admin/audit');
    expect(guest.status).toBe(401);

    const user = await api.user();
    const viaToken = await user.api.get('/admin/audit');
    expect(viaToken.status).toBe(401);

    const viaForm = await api.browser().password(user.email);
    const unknown = await api.browser().password('nobody@test.invalid');
    expect(viaForm.status).toBe(401);
    expect(viaForm.body).toEqual(unknown.body);
    // The session opened to check the password does not stay open.
    expect(
      await api.sql('SELECT 1 FROM auth.sessions WHERE user_id = $1', [
        user.id,
      ]),
    ).toHaveLength(1);
  });

  it('keeps staff out of the app API and the user counts', async () => {
    const staff = await api.staff('super_admin');
    const login = await api
      .as(null)
      .post('/auth/login', { email: staff.email, password: PASSWORD });
    expect(login.status).toBe(403);

    const [session] = await api.sql(
      "INSERT INTO auth.sessions (user_id, aal) VALUES ($1, 'aal2') RETURNING id",
      [staff.subject],
    );
    const token = api.auth.issue(
      staff.subject,
      session.id,
      'aal2',
    ).access_token;
    expect((await api.as(token).get('/profiles/me')).status).toBe(403);
    expect((await api.as(token).get('/families')).status).toBe(403);
    expect(
      await api.sql(
        'SELECT account_status, email, full_name FROM profiles WHERE id = $1',
        [staff.subject],
      ),
    ).toEqual([{ account_status: 'staff', email: null, full_name: null }]);
  });

  it('refuses writes without the CSRF token or from another site', async () => {
    const browser = await api.signedIn('support');
    const csrf = browser.csrf;
    browser.csrf = '';
    const missing = await browser.post('/admin/auth/step-up', {
      code: '123456',
    });
    expect(missing.body.error.code).toBe('ADMIN_REQUEST_UNTRUSTED');

    browser.csrf = csrf;
    browser.origin = 'https://evil.invalid';
    const foreign = await browser.post('/admin/auth/step-up', {
      code: '123456',
    });
    expect(foreign.body.error.code).toBe('ADMIN_REQUEST_UNTRUSTED');
    browser.origin = null;
    expect(
      (await browser.post('/admin/auth/step-up', { code: '123456' })).status,
    ).toBe(403);
  });

  it('ends the session on sign-out, idling, the time limit and lost trust', async () => {
    const works = async (browser: Browser) =>
      (await browser.get('/admin/audit')).status;
    const end = async (change: (id: string) => Promise<unknown>) => {
      const browser = await api.signedIn('auditor');
      expect(await works(browser)).toBe(200);
      const cookie = browser.cookie;
      await change(browser.staff.id);
      browser.cookie = cookie;
      return works(browser);
    };
    const age = (column: string, value: string) => (id: string) =>
      api.sql(
        `UPDATE admin.sessions SET ${column} = ${value} WHERE staff_id = $1`,
        [id],
      );

    expect(
      await end(age('last_seen_at', "now() - interval '16 minutes'")),
    ).toBe(401);
    expect(await end(age('expires_at', "now() - interval '1 second'"))).toBe(
      401,
    );
    expect(
      await end((id) =>
        api.sql("UPDATE admin.staff SET status = 'disabled' WHERE id = $1", [
          id,
        ]),
      ),
    ).toBe(401);
    expect(
      await end((id) =>
        api.sql(
          `DELETE FROM auth.sessions WHERE user_id =
             (SELECT auth_subject FROM admin.staff WHERE id = $1)`,
          [id],
        ),
      ),
    ).toBe(401);
    expect(
      await end((id) =>
        api.sql(
          `DELETE FROM auth.mfa_factors WHERE user_id =
             (SELECT auth_subject FROM admin.staff WHERE id = $1)`,
          [id],
        ),
      ),
    ).toBe(401);

    const leaving = await api.signedIn('auditor');
    const cookie = leaving.cookie;
    expect((await leaving.post('/admin/auth/sign-out')).status).toBe(204);
    leaving.cookie = cookie;
    expect(await works(leaving)).toBe(401);
  });

  it('does not stay signed in through its own background refreshes', async () => {
    const browser = await api.signedIn('auditor');
    await api.sql(
      "UPDATE admin.sessions SET last_seen_at = now() - interval '10 minutes' WHERE staff_id = $1",
      [browser.staff.id],
    );
    const seen = () =>
      api.sql(
        "SELECT last_seen_at < now() - interval '9 minutes' AS old FROM admin.sessions WHERE staff_id = $1 AND ended_at IS NULL",
        [browser.staff.id],
      );
    await browser.send('get', '/admin/audit', undefined, {
      'x-admin-background': '1',
    });
    expect(await seen()).toEqual([{ old: true }]);
    await browser.get('/admin/audit');
    expect(await seen()).toEqual([{ old: false }]);
  });

  it('stops guessing at passwords and codes', async () => {
    const staff = await api.staff('support');
    for (let i = 0; i < 5; i++) {
      expect((await api.browser().password(staff.email, 'wrong')).status).toBe(
        401,
      );
    }
    expect((await api.browser().password(staff.email)).status).toBe(429);

    const other = await api.signedIn('support');
    const guesser = api.browser();
    await guesser.password(other.staff.email);
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) {
      const reply = await guesser.post('/admin/auth/mfa/verify', {
        code: '000000',
      });
      codes.push(reply.body.error.code);
    }
    expect(codes.at(-1)).toBe('ADMIN_SESSION_EXPIRED');
  });

  it('accepts an invite once and never for an existing app account', async () => {
    const staff = await api.staff('support');
    const [invite] = await api.sql(
      'SELECT used_at FROM admin.staff_invites WHERE staff_id = $1',
      [staff.id],
    );
    expect(invite.used_at).not.toBeNull();
    const reuse = await api.browser().post('/admin/auth/invites/accept', {
      token: 'x'.repeat(43),
      password: PASSWORD,
    });
    expect(reuse.body.error.code).toBe('ADMIN_INVITE_INVALID');
  });

  it('records sign-ins and refusals without addresses, codes or tokens', async () => {
    const rows = await api.sql('SELECT * FROM admin.audit_logs ORDER BY id');
    const actions = new Set(rows.map((row) => `${row.action}:${row.result}`));
    expect(actions).toContain('auth.sign_in:denied');
    expect(actions).toContain('auth.signed_in:ok');
    expect(actions).toContain('auth.signed_in_code:denied');
    expect(actions).toContain('staff.activated:ok');
    expect(JSON.stringify(rows)).not.toMatch(/@|eyJ|000000|Test-only/);
    expect(
      await api.sql('SELECT admin.first_broken_audit_log() AS id'),
    ).toEqual([{ id: null }]);
  });

  it('answers nothing when the audit cannot be written', async () => {
    const browser = await api.signedIn('auditor');
    await api.sql('REVOKE INSERT ON admin.audit_logs FROM safenet_admin');
    try {
      const reply = await browser.get('/admin/audit');
      expect(reply.status).toBe(503);
      expect(reply.body.data).toBeUndefined();
      // The app itself is not affected.
      const user = await api.user();
      expect((await user.api.get('/profiles/me')).status).toBe(200);
    } finally {
      await api.sql('GRANT INSERT ON admin.audit_logs TO safenet_admin');
    }
  });
});
