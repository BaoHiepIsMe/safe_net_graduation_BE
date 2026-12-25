import { StaffInvitesService } from '../../src/modules/admin/staff/staff-invites.service';
import { AdminWorkerService } from '../../src/modules/admin/worker/admin-worker.service';
import { ORIGIN, PASSWORD, TestApi, uuid } from './harness';

type Staff = Awaited<ReturnType<TestApi['signedIn']>>;

describe('staff and their rights (real PostgreSQL)', () => {
  let api: TestApi;
  let ann: Staff;
  let bob: Staff;
  let invites: StaffInvitesService;

  const propose = async (who: Staff, path: string, body: object = {}) => {
    const reply = await who.post(`/admin/staff/${path}`, {
      clientRequestId: uuid(),
      ...body,
    });
    if (reply.status >= 300) throw new Error(reply.text);
    return reply.body.data.ref as string;
  };
  const decide = async (who: Staff, ref: string, decision = 'approve') => {
    const seen = await ann.get(`/admin/approvals/${ref}`);
    return who.post(`/admin/approvals/${ref}/decision`, {
      payloadHash: seen.body.data.payloadHash,
      decision,
      ...(decision === 'reject' && { reasonCode: 'not_needed' }),
    });
  };
  const row = async (code: string) =>
    (
      await api.sql(
        'SELECT id, role, status, auth_subject, invited_by, sponsor_id FROM admin.staff WHERE code = $1',
        [code],
      )
    )[0];
  const invite = (who: Staff, email: string, role: string) =>
    propose(who, 'invites', { email, displayName: 'Người Mới', role });
  /** Invites [email], has it approved and accepted, and signs them in. */
  const joined = async (by: Staff, approver: Staff, role: string) => {
    const email = `n${uuid().slice(0, 8)}@staff.invalid`;
    const ref = await invite(by, email, role);
    expect((await decide(approver, ref)).status).toBe(200);
    await invites.send();
    const mail = api.mails.find((item) => item.to === email)!;
    const token = /accept-invite#([\w-]+)/.exec(mail.text)![1];
    const browser = api.browser();
    const reply = await browser.post('/admin/auth/invites/accept', {
      token,
      password: PASSWORD,
    });
    if (reply.status !== 204) throw new Error(reply.text);
    const [{ code, auth_subject }] = await api.sql(
      'SELECT code, auth_subject FROM admin.staff WHERE email = $1',
      [email],
    );
    await api.sql(
      `INSERT INTO auth.mfa_factors (user_id, friendly_name, factor_type, status, secret)
       SELECT $1, 'test', 'totp', 'verified', secret FROM auth.mfa_factors
       WHERE status::text = 'verified' LIMIT 1`,
      [auth_subject],
    );
    await browser.signIn(email);
    return Object.assign(browser, { staff: { code, email } });
  };

  beforeAll(async () => {
    api = await TestApi.start();
    ann = await api.signedIn('super_admin');
    bob = await api.signedIn('super_admin');
    invites = api.app.get(StaffInvitesService);
  });
  afterAll(() => api?.stop());

  it('invites with a second approval and mails the link to nobody else', async () => {
    const email = 'moi@staff.invalid';
    const ref = await invite(ann, email, 'support');
    expect(
      await api.sql('SELECT 1 FROM admin.staff WHERE email = $1', [email]),
    ).toHaveLength(0);
    expect((await decide(ann, ref)).body.error.code).toBe(
      'ADMIN_SELF_APPROVAL',
    );
    const approved = await decide(bob, ref);
    expect(approved.body.data).toMatchObject({
      kind: 'staff_change',
      status: 'applied',
    });
    const code = approved.body.data.subjectRef as string;

    const waiting = await ann.get(`/admin/staff/${code}`);
    expect(waiting.body.data).toMatchObject({
      status: 'invited',
      invitation: { mailState: 'pending' },
    });
    await Promise.all([invites.send(), invites.send()]);
    const mails = api.mails.filter((item) => item.to === email);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain(`${ORIGIN}/accept-invite#`);
    const token = /accept-invite#([\w-]+)/.exec(mails[0].text)![1];
    expect(
      await api.sql('SELECT 1 FROM admin.staff_invites WHERE token_hash = $1', [
        token,
      ]),
    ).toHaveLength(0);

    const seen = await bob.get(`/admin/staff/${code}`);
    expect(seen.body.data.invitation.mailState).toBe('sent');
    expect(seen.text).not.toContain(token);
    expect(seen.text).not.toContain(email);

    // A new link makes the old one useless.
    expect((await ann.post(`/admin/staff/${code}/resend-invite`)).status).toBe(
      200,
    );
    await invites.send();
    const accept = (value: string) =>
      api.browser().post('/admin/auth/invites/accept', {
        token: value,
        password: PASSWORD,
      });
    expect((await accept(token)).body.error.code).toBe('ADMIN_INVITE_INVALID');
    const newest = api.mails.filter((item) => item.to === email).at(-1)!;
    const fresh = /accept-invite#([\w-]+)/.exec(newest.text)![1];
    expect((await accept(fresh)).status).toBe(204);
    expect((await accept(fresh)).body.error.code).toBe('ADMIN_INVITE_INVALID');
    expect((await row(code)).status).toBe('active');

    const audit = await api.sql(
      'SELECT action, approver_code FROM admin.audit_logs WHERE object_ref = $1 ORDER BY id',
      [code],
    );
    expect(audit.map((item) => item.action)).toEqual(
      expect.arrayContaining([
        'staff.changed',
        'staff.invite_mailed',
        'staff.resend_invite',
      ]),
    );
    expect(
      await api.sql(
        `SELECT 1 FROM admin.audit_logs l WHERE l::text LIKE '%moi@staff%'`,
      ),
    ).toHaveLength(0);
  });

  it('takes one mailbox once, however it is written', async () => {
    const [{ email }] = await api.sql(
      'SELECT email FROM admin.staff WHERE code = $1',
      [ann.staff.code],
    );
    const again = await bob.post('/admin/staff/invites', {
      clientRequestId: uuid(),
      email: email.toUpperCase().replace('@', '+hai@'),
      displayName: 'Tài khoản phụ',
      role: 'super_admin',
    });
    expect(again.status).toBe(409);
    await invite(ann, 'cho@staff.invalid', 'support');
    const twice = await bob.post('/admin/staff/invites', {
      clientRequestId: uuid(),
      email: 'cho+1@staff.invalid',
      displayName: 'Trùng',
      role: 'support',
    });
    expect(twice.status).toBe(409);
  });

  it('gives a second account no second vote', async () => {
    const second = await joined(ann, bob, 'super_admin');
    const target = await api.staff('support');

    const one = await propose(ann, `${target.code}/role`, {
      role: 'super_admin',
    });
    expect(
      (await second.get(`/admin/approvals/${one}`)).body.data.mayDecide,
    ).toBe(false);
    expect((await decide(second as Staff, one)).status).toBe(403);
    const other = await propose(second as Staff, `${target.code}/disable`, {
      reasonCode: 'left',
    });
    expect(other).toBeNull();

    // Not after someone else proposed their role either.
    const down = await propose(bob, `${second.staff.code}/role`, {
      role: 'auditor',
    });
    expect((await decide(ann, down)).status).toBe(200);
    const up = await propose(bob, `${second.staff.code}/role`, {
      role: 'super_admin',
    });
    expect((await decide(ann, up)).status).toBe(200);
    await second.signIn(second.staff.email);
    const after = await propose(ann, `${bob.staff.code}/role`, {
      role: 'support',
    });
    expect((await decide(second as Staff, after)).status).toBe(403);
    // Bob is the one it is about.
    expect((await decide(bob, after)).status).toBe(403);
    expect((await ann.post(`/admin/approvals/${after}/withdraw`)).status).toBe(
      200,
    );
  });

  it('refuses changes to oneself, stale ones and a reused request', async () => {
    const own = await ann.post(`/admin/staff/${ann.staff.code}/role`, {
      clientRequestId: uuid(),
      role: 'auditor',
    });
    expect(own.body.error.code).toBe('ADMIN_SELF_APPROVAL');
    expect(
      (
        await ann.post(`/admin/staff/${ann.staff.code}/disable`, {
          clientRequestId: uuid(),
          reasonCode: 'left',
        })
      ).status,
    ).toBe(403);

    const target = await api.staff('security');
    const request = { clientRequestId: uuid(), role: 'auditor' };
    const first = await ann.post(`/admin/staff/${target.code}/role`, request);
    const repeat = await ann.post(`/admin/staff/${target.code}/role`, request);
    expect(repeat.body.data.ref).toBe(first.body.data.ref);
    expect(
      (
        await ann.post(`/admin/staff/${target.code}/role`, {
          ...request,
          role: 'support',
        })
      ).status,
    ).toBe(409);
    // The role moved on, so what was approved no longer fits.
    await api.sql(`UPDATE admin.staff SET role = 'support' WHERE code = $1`, [
      target.code,
    ]);
    expect((await decide(bob, first.body.data.ref)).status).toBe(409);
    expect((await row(target.code)).role).toBe('support');
  });

  it('ends the sessions of someone whose rights changed, and hands their work on', async () => {
    const support = await api.signedIn('support');
    const person = await api.user();
    await api.sql(
      `INSERT INTO admin.account_refs (user_id, ref) VALUES ($1, 'TK-TESTONLY') ON CONFLICT DO NOTHING`,
      [person.id],
    );
    const [ticket] = await api.sql(
      `INSERT INTO support_tickets (user_id, account_ref, category, priority, client_request_id, fingerprint, assignee_id)
       SELECT $1, 'TK-TESTONLY', 'app_error', 'normal', gen_random_uuid(), repeat('0', 64), id FROM admin.staff WHERE code = $2
       RETURNING id`,
      [person.id, support.staff.code],
    );
    expect((await support.get('/admin/me')).status).toBe(200);
    const done = await ann.post(`/admin/staff/${support.staff.code}/disable`, {
      clientRequestId: uuid(),
      reasonCode: 'security_concern',
    });
    expect(done.body.data).toEqual({ ref: null });
    expect((await support.get('/admin/me')).status).toBe(401);
    expect((await support.password(support.staff.email)).status).toBe(401);

    const other = await api.staff('support');
    await api.app.get(AdminWorkerService).runDue();
    const [{ assignee_id }] = await api.sql(
      'SELECT assignee_id FROM support_tickets WHERE id = $1',
      [ticket.id],
    );
    expect(assignee_id).not.toBe(support.staff.id);
    expect(assignee_id).not.toBeNull();
    expect(other.code).toBeDefined();

    const back = await propose(ann, `${support.staff.code}/restore`);
    expect((await row(support.staff.code)).status).toBe('disabled');
    expect((await decide(bob, back)).status).toBe(200);
    expect((await row(support.staff.code)).status).toBe('active');
    expect((await support.get('/admin/me')).status).toBe(401);
  });

  it('always leaves two active Super Admins, two changes at once included', async () => {
    await api.sql(
      `UPDATE admin.staff SET status = 'disabled' WHERE role = 'super_admin' AND code NOT IN ($1, $2)`,
      [ann.staff.code, bob.staff.code],
    );
    const cat = await api.signedIn('super_admin');
    const dan = await api.signedIn('super_admin');
    const cases = [
      {
        ref: await propose(ann, `${cat.staff.code}/disable`, {
          reasonCode: 'left',
        }),
        by: bob,
      },
      {
        ref: await propose(ann, `${dan.staff.code}/disable`, {
          reasonCode: 'left',
        }),
        by: bob,
      },
      {
        ref: await propose(cat, `${ann.staff.code}/role`, { role: 'support' }),
        by: dan,
      },
    ];
    const hashes = await Promise.all(
      cases.map((item) => bob.get(`/admin/approvals/${item.ref}`)),
    );
    const replies = await Promise.all(
      cases.map((item, index) =>
        item.by.post(`/admin/approvals/${item.ref}/decision`, {
          payloadHash: hashes[index].body.data.payloadHash,
          decision: 'approve',
        }),
      ),
    );
    // Whoever lost their rights first no longer counts for the others.
    expect(replies.filter((reply) => reply.status === 200).length).toBeLessThan(
      3,
    );
    const active = () =>
      api.sql(
        `SELECT code FROM admin.staff WHERE role = 'super_admin' AND status = 'active'`,
      );
    expect((await active()).length).toBeGreaterThanOrEqual(2);

    // And the database itself refuses to go below two.
    await api.sql(
      `UPDATE admin.staff SET status = CASE WHEN code IN ($1, $2) THEN 'active' ELSE 'disabled' END,
         role = 'super_admin' WHERE code IN ($1, $2, $3, $4)`,
      [ann.staff.code, bob.staff.code, cat.staff.code, dan.staff.code],
    );
    // Whoever lost their rights above lost their session too.
    ann = Object.assign(api.browser(), { staff: ann.staff });
    await ann.signIn(ann.staff.email);
    await ann.stepUp(ann.staff.email);
    const last = await propose(ann, `${bob.staff.code}/disable`, {
      reasonCode: 'left',
    });
    const [{ problem }] = await api.sql(
      `SELECT admin.apply_staff_change(a) AS problem FROM admin.approvals a WHERE ref = $1`,
      [last],
    );
    expect(problem).toBe('last_super_admins');
    expect(await active()).toHaveLength(2);
    bob = Object.assign(api.browser(), { staff: bob.staff });
    await bob.signIn(bob.staff.email);
  });

  it('is for Super Admins only, with a fresh code for changes', async () => {
    for (const role of ['support', 'security', 'auditor'] as const) {
      const other = await api.signedIn(role);
      expect((await other.get('/admin/staff')).status).toBe(403);
      expect((await other.get('/admin/staff/roles')).status).toBe(403);
      expect(
        (
          await other.post('/admin/staff/invites', {
            clientRequestId: uuid(),
            email: 'x@staff.invalid',
            displayName: 'Xin',
            role: 'super_admin',
          })
        ).status,
      ).toBe(403);
    }
    await api.sql('UPDATE admin.sessions SET step_up_at = NULL');
    const late = await bob.post('/admin/staff/invites', {
      clientRequestId: uuid(),
      email: 'x@staff.invalid',
      displayName: 'Xin',
      role: 'support',
    });
    expect(late.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    const roles = await bob.get('/admin/staff/roles');
    expect(roles.body.data).toHaveLength(4);
    const list = await bob.get('/admin/staff?limit=50');
    expect(list.text).not.toContain('@');
    expect(list.text).not.toMatch(/auth_?subject/i);
  });
});
