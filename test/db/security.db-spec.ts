import { ServiceCountersService } from '../../src/modules/metrics/service-counters.service';
import { AdminWorkerService } from '../../src/modules/admin/worker/admin-worker.service';
import { type Browser, TestApi, uuid } from './harness';

type User = Awaited<ReturnType<TestApi['user']>>;
type Staff = Awaited<ReturnType<TestApi['signedIn']>>;

describe('incidents, approvals and restrictions (real PostgreSQL)', () => {
  let api: TestApi;
  let support: Staff;
  let security: Staff;
  let boss: Staff;
  let boss2: Staff;

  const ticketOf = async (user: User, category = 'abuse') =>
    (
      await user.api.post('/me/tickets', {
        clientRequestId: uuid(),
        category,
        description: 'NOI-DUNG-RIENG: có người làm phiền tôi',
      })
    ).body.data.ref as string;
  const escalate = async (ticket: string, kind: string) =>
    support.post(`/admin/tickets/${ticket}/escalate`, {
      kind,
      summary: 'Người gửi báo bị làm phiền nhiều lần',
    });
  /** A family of two, so that one can write to and about the other. */
  const family = async () => {
    const [a, b] = [await api.user(), await api.user()];
    // One transaction: a family must have its owner among its managers.
    const id = uuid();
    await api.sql(`BEGIN;
      INSERT INTO families (id, family_name, owner_user_id) VALUES ('${id}', 'Nhà thử', '${a.id}');
      INSERT INTO family_members (family_id, user_id, family_label, status, can_manage_care)
      VALUES ('${id}', '${a.id}', 'other', 'accepted', true), ('${id}', '${b.id}', 'other', 'accepted', true);
      COMMIT`);
    return { a, b, id };
  };
  /** An incident confirmed about [offender], as reported by [reporter]. */
  const confirmed = async (reporter: User, offender: User) => {
    const { ref } = (await escalate(await ticketOf(reporter), 'harassment'))
      .body.data;
    const linked = await security.post(
      `/admin/security/incidents/${ref}/account`,
      { by: 'email', value: offender.email },
    );
    if (linked.status !== 200) throw new Error(linked.text);
    for (const [from, status] of [
      ['new', 'investigating'],
      ['investigating', 'confirmed'],
    ]) {
      await security.patch(`/admin/security/incidents/${ref}`, {
        from,
        status,
      });
    }
    return ref as string;
  };
  const propose = (
    incident: string,
    extra: object = {},
    who: Browser = security,
  ) =>
    who.post('/admin/restrictions', {
      clientRequestId: uuid(),
      incident,
      level: 'feature',
      feature: 'chat_send',
      days: 7,
      reasonCode: 'harassment',
      rationale: 'Tín hiệu và báo cáo trùng nhau',
      ...extra,
    });
  const decide = async (who: Browser, ref: string, extra: object = {}) => {
    const seen = await boss.get(`/admin/approvals/${ref}`);
    return who.post(`/admin/approvals/${ref}/decision`, {
      payloadHash: seen.body.data.payloadHash,
      decision: 'approve',
      ...extra,
    });
  };
  const steppedUp = async (role: Parameters<TestApi['signedIn']>[0]) => {
    const staff = await api.signedIn(role);
    await staff.stepUp(staff.staff.email);
    return staff;
  };

  beforeAll(async () => {
    api = await TestApi.start();
    support = await api.signedIn('support');
    security = await steppedUp('security');
    boss = await steppedUp('super_admin');
    boss2 = await steppedUp('super_admin');
  }, 60_000);
  afterAll(() => api.stop());

  it('hands a ticket to Security with a summary and nothing more', async () => {
    const user = await api.user();
    const ticket = await ticketOf(user, 'access');
    expect(
      (
        await security.post(`/admin/tickets/${ticket}/escalate`, {
          kind: 'takeover',
          summary: 'Tự chuyển cho mình',
        })
      ).status,
    ).toBe(403);
    const made = await escalate(ticket, 'takeover');
    expect(made.status).toBe(201);
    expect((await escalate(ticket, 'takeover')).status).toBe(409);
    const { ref } = made.body.data;

    const read = await security.get(`/admin/security/incidents/${ref}`);
    expect(read.body.data).toMatchObject({
      ticketRef: ticket,
      accountRef: expect.stringMatching(/^TK-/),
      signals: { failedCodes: 'none', requestedCodes: 'none' },
    });
    expect(read.text).not.toMatch(/NOI-DUNG-RIENG|test\.invalid/);
    expect(read.text).not.toContain(user.id);
    // Security reaches the masked account of the case, not the ticket.
    expect((await security.get(`/admin/tickets/${ticket}`)).status).toBe(403);
    const account = await security.get(
      `/admin/accounts/${read.body.data.accountRef}`,
    );
    expect(account.body.data).toMatchObject({
      incidents: [{ ref }],
      cases: [],
    });
    // Another Security member and Support see nothing of it.
    const other = await api.signedIn('security');
    expect((await other.get(`/admin/security/incidents/${ref}`)).status).toBe(
      404,
    );
    expect((await support.get(`/admin/security/incidents/${ref}`)).status).toBe(
      403,
    );
    const queue = await boss.get('/admin/security/incidents/queue');
    expect(queue.text).not.toMatch(/làm phiền|TK-|HT-/);
    await api.sql("UPDATE admin.staff SET status = 'disabled' WHERE id = $1", [
      other.staff.id,
    ]);
  });

  it('finds a reported account only among people the author has met', async () => {
    const { a, b } = await family();
    const stranger = await api.user();
    const { ref } = (await escalate(await ticketOf(a), 'harassment')).body.data;
    const link = (value: string) =>
      security.post(`/admin/security/incidents/${ref}/account`, {
        by: 'email',
        value,
      });
    const nobody = await link('nobody@test.invalid');
    const outside = await link(stranger.email);
    expect(nobody.status).toBe(404);
    expect(outside.body).toEqual(nobody.body);
    expect((await link(a.email)).status).toBe(404);
    const found = await link(b.email);
    expect(found.body.data.accountRef).toMatch(/^TK-/);
    expect(found.text).not.toContain(b.email);
    // Named once: it cannot be used to look up one person after another.
    expect((await link(b.email)).status).toBe(404);
  });

  it('restricts one feature after another person approves, until its end', async () => {
    const { a, b, id } = await family();
    const chat = async () =>
      (
        await b.api.post(`/conversations/${uuid()}/messages`, {
          clientMessageId: uuid(),
          type: 'text',
          content: 'xin chào',
        })
      ).body.error?.code as string;
    const invite = async () =>
      (await b.api.get(`/families/${id}/invite-code`)).body.error?.code;
    expect(await chat()).not.toBe('FEATURE_RESTRICTED');

    const incident = await confirmed(a, b);
    const request = { clientRequestId: uuid() };
    const [one, two] = await Promise.all([
      propose(incident, request),
      propose(incident, request),
    ]);
    expect(one.body.data.ref).toBe(two.body.data.ref);
    const { ref } = one.body.data;
    expect((await propose(incident, { ...request, days: 8 })).status).toBe(409);
    expect((await propose(incident)).status).toBe(409);
    expect((await propose(incident, { days: 31 })).status).toBe(400);
    expect((await propose(incident, { days: undefined })).status).toBe(400);
    expect((await propose(incident, { feature: 'sos' })).status).toBe(400);
    expect((await propose(incident, {}, support)).status).toBe(403);

    // The proposer, a changed content and a missing second factor are refused.
    expect((await decide(security, ref)).status).toBe(403);
    expect(
      (await decide(boss, ref, { payloadHash: '0'.repeat(64) })).status,
    ).toBe(409);
    const fresh = await api.signedIn('super_admin');
    await api.sql(
      "UPDATE admin.sessions SET step_up_at = now() - interval '1 hour' WHERE staff_id = $1",
      [fresh.staff.id],
    );
    expect((await decide(fresh, ref)).body.error.code).toBe(
      'ADMIN_STEP_UP_REQUIRED',
    );
    expect(await chat()).not.toBe('FEATURE_RESTRICTED');
    await expect(
      api.sql(
        `UPDATE admin.approvals SET payload = payload || '{"days": 30}' WHERE ref = $1`,
        [ref],
      ),
    ).rejects.toThrow(/cannot be changed/);

    const { accountRef } = (
      await security.get(`/admin/security/incidents/${incident}`)
    ).body.data;
    expect((await boss.get(`/admin/accounts/${accountRef}`)).status).toBe(200);
    const both = await Promise.all([decide(boss, ref), decide(boss2, ref)]);
    expect(both.map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect(
      await api.sql(
        'SELECT 1 FROM admin.restrictions WHERE approval_ref = $1',
        [ref],
      ),
    ).toHaveLength(1);
    // Unlike Security, an approver keeps seeing the masked account.
    expect((await boss.get(`/admin/accounts/${accountRef}`)).status).toBe(200);

    expect(await chat()).toBe('FEATURE_RESTRICTED');
    expect(await invite()).not.toBe('FEATURE_RESTRICTED');
    const [{ account_status: status }] = await api.sql(
      'SELECT account_status FROM profiles WHERE id = $1',
      [b.id],
    );
    expect(status).toBe('active');
    // Everything a person's safety or appeal needs still answers.
    for (const path of [
      '/sos',
      '/sos/contacts',
      '/notifications',
      '/me/tickets',
      '/profiles/me',
    ]) {
      expect((await b.api.get(path)).status).toBe(200);
    }
    expect((await b.api.post('/sos', {})).body.error.code).toBe(
      'VALIDATION_ERROR',
    );
    expect(await ticketOf(b, 'complaint')).toMatch(/^HT-/);

    await api.app.get(AdminWorkerService).runDue();
    const notices = await api.sql(
      'SELECT notification_type, title, message FROM notifications WHERE recipient_user_id = $1',
      [b.id],
    );
    expect(notices).toHaveLength(1);
    expect(notices[0].notification_type).toBe('account_notice');
    expect(notices[0].message).toMatch(/gửi tin nhắn đến .*khiếu nại.*HC-/);

    // While someone in the family needs help everybody may write; and the
    // portal shows no trace of it.
    await api.sql(
      `INSERT INTO sos_events (actor_user_id, client_request_id, request_fingerprint, family_id)
       VALUES ($1, gen_random_uuid(), repeat('a', 64), $2)`,
      [a.id, id],
    );
    expect(await chat()).not.toBe('FEATURE_RESTRICTED');
    const listed = await security.get('/admin/restrictions?state=active');
    expect(listed.body.data).toHaveLength(1);
    expect(listed.text).not.toMatch(/sos|emergency/i);
    await api.sql(
      "UPDATE sos_events SET status = 'resolved', resolved_at = now()",
    );
    expect(await chat()).toBe('FEATURE_RESTRICTED');

    // It ends on time with no job running.
    await api.sql(
      "UPDATE admin.restrictions SET starts_at = now() - interval '8 days', ends_at = now() - interval '1 second'",
    );
    expect(await chat()).not.toBe('FEATURE_RESTRICTED');
  });

  it('lets a Super Admin handle an incident, never approve their own proposal', async () => {
    const { a, b } = await family();
    const ticket = await ticketOf(a);
    const { ref } = (
      await boss.post(`/admin/tickets/${ticket}/escalate`, {
        kind: 'harassment',
        summary: 'Người gửi báo bị làm phiền',
      })
    ).body.data;
    const at = `/admin/security/incidents/${ref}`;
    const linked = await boss.post(`${at}/account`, {
      by: 'email',
      value: b.email,
    });
    expect(linked.status).toBe(200);
    for (const [from, status] of [
      ['new', 'investigating'],
      ['investigating', 'confirmed'],
    ]) {
      expect((await boss.patch(at, { from, status })).status).toBe(200);
    }
    // It is still Security's: given to them, and theirs to read.
    expect((await security.get(at)).status).toBe(200);

    const made = await propose(ref, {}, boss);
    expect(made.status).toBe(201);
    const proposal = made.body.data.ref as string;
    const own = await decide(boss, proposal);
    expect(own.status).toBe(403);
    expect(
      await api.sql(
        'SELECT 1 FROM admin.restrictions WHERE approval_ref = $1',
        [proposal],
      ),
    ).toEqual([]);
    const other = await decide(boss2, proposal);
    expect(other.body.data).toMatchObject({ status: 'applied' });

    // Lifting it early takes another person as well.
    const [{ ref: restriction }] = await api.sql<{ ref: string }>(
      'SELECT ref FROM admin.restrictions WHERE approval_ref = $1',
      [proposal],
    );
    const lift = await boss.post(`/admin/restrictions/${restriction}/lift`, {
      clientRequestId: uuid(),
      reasonCode: 'appeal_accepted',
      rationale: 'Khiếu nại có căn cứ',
    });
    expect(lift.status).toBe(201);
    expect((await decide(boss, lift.body.data.ref)).status).toBe(403);
    expect((await decide(boss2, lift.body.data.ref)).body.data).toMatchObject({
      status: 'applied',
    });
  });

  it('hands a finding of a Super Admin to Security', async () => {
    const made = await boss.post('/admin/security/incidents', {
      kind: 'code_abuse',
      summary: 'Đăng nhập sai tăng bất thường',
    });
    expect(made.status).toBe(201);
    const [{ assignee_id: assignee }] = await api.sql(
      'SELECT assignee_id FROM admin.security_incidents WHERE ref = $1',
      [made.body.data.ref],
    );
    expect(assignee).toBe(security.staff.id);
  });

  it('takes two approvers for a long suspension, both still in office', async () => {
    const { a, b } = await family();
    const incident = await confirmed(a, b);
    const { ref } = (
      await propose(incident, {
        level: 'long_suspension',
        feature: undefined,
        days: 60,
      })
    ).body.data;
    const boss3 = await steppedUp('super_admin');
    expect((await decide(boss3, ref)).body.data).toMatchObject({
      status: 'pending',
      required: 2,
    });
    expect((await decide(boss3, ref)).status).toBe(409);
    // An approval stops counting when its author leaves.
    await api.sql("UPDATE admin.staff SET status = 'disabled' WHERE id = $1", [
      boss3.staff.id,
    ]);
    expect((await decide(boss, ref)).body.data.status).toBe('pending');
    // Neither does a proposal stand once its author has another role.
    await api.sql("UPDATE admin.staff SET role = 'auditor' WHERE id = $1", [
      security.staff.id,
    ]);
    expect((await decide(boss2, ref)).status).toBe(409);
    await api.sql("UPDATE admin.staff SET role = 'security' WHERE id = $1", [
      security.staff.id,
    ]);
    expect((await decide(boss2, ref)).body.data.status).toBe('applied');
    expect((await b.api.get('/sos')).status).toBe(200);
    expect((await b.api.get('/families')).status).toBe(200);
  });

  it('lifts a restriction early after an appeal, by the same process', async () => {
    const { a, b } = await family();
    const incident = await confirmed(a, b);
    const { ref } = (await propose(incident)).body.data;
    await decide(boss, ref);
    const [{ ref: restriction }] = await api.sql(
      'SELECT ref FROM admin.restrictions WHERE approval_ref = $1',
      [ref],
    );
    // The appeal goes to someone who did not propose it.
    const second = await steppedUp('security');
    const appeal = await escalate(await ticketOf(b, 'complaint'), 'appeal');
    const seen = await second.get(
      `/admin/security/incidents/${appeal.body.data.ref}`,
    );
    expect(seen.body.data.restrictions).toEqual([
      expect.objectContaining({ ref: restriction }),
    ]);
    const lift = await second.post(`/admin/restrictions/${restriction}/lift`, {
      clientRequestId: uuid(),
      reasonCode: 'appeal_accepted',
      rationale: 'Người bị báo cáo có bằng chứng',
    });
    expect(lift.status).toBe(201);
    expect((await decide(boss, lift.body.data.ref)).status).toBe(200);
    const [row] = await api.sql(
      'SELECT lifted_at, lift_reason FROM admin.restrictions WHERE ref = $1',
      [restriction],
    );
    expect(row).toMatchObject({ lift_reason: 'appeal_accepted' });
    expect(
      await api.sql("SELECT * FROM admin.active_restriction($1, 'chat_send')", [
        b.id,
      ]),
    ).toEqual([]);
    await api.app.get(AdminWorkerService).runDue();
    await api.app.get(AdminWorkerService).runDue();
    expect(
      await api.sql(
        "SELECT 1 FROM notifications WHERE recipient_user_id = $1 AND notification_type = 'account_notice'",
        [b.id],
      ),
    ).toHaveLength(2);
    await api.sql("UPDATE admin.staff SET status = 'disabled' WHERE id = $1", [
      second.staff.id,
    ]);
  });

  it('withdraws, rejects and outlives proposals without applying them', async () => {
    const { a, b } = await family();
    const incident = await confirmed(a, b);
    const next = async () => (await propose(incident)).body.data.ref as string;
    const withdrawn = await next();
    expect(
      (await boss.post(`/admin/approvals/${withdrawn}/withdraw`)).status,
    ).toBe(409);
    await security.post(`/admin/approvals/${withdrawn}/withdraw`);
    expect((await decide(boss, withdrawn)).status).toBe(409);
    const rejected = await next();
    expect((await decide(boss, rejected, { decision: 'reject' })).status).toBe(
      400,
    );
    await decide(boss, rejected, {
      decision: 'reject',
      reasonCode: 'disproportionate',
    });
    expect((await decide(boss2, rejected)).status).toBe(409);
    const late = await next();
    await api.sql(
      'ALTER TABLE admin.approvals DISABLE TRIGGER approvals_keep_content',
    );
    await api.sql(
      "UPDATE admin.approvals SET expires_at = now() - interval '1 minute' WHERE ref = $1",
      [late],
    );
    await api.sql(
      'ALTER TABLE admin.approvals ENABLE TRIGGER approvals_keep_content',
    );
    expect((await decide(boss, late)).status).toBe(409);
    expect(await next()).toMatch(/^DX-/);
    expect(
      await api.sql(
        'SELECT 1 FROM admin.restrictions WHERE incident_ref = $1',
        [incident],
      ),
    ).toEqual([]);
  });

  it('keeps session revocation locked, whoever asks', async () => {
    const user = await api.user();
    const { ref } = (await escalate(await ticketOf(user, 'access'), 'takeover'))
      .body.data;
    const refused = await security.post(
      `/admin/security/incidents/${ref}/revoke-sessions`,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('ADMIN_FEATURE_LOCKED');
    expect(refused.text).not.toMatch(/sos/i);
    expect((await user.api.get('/profiles/me')).status).toBe(200);
  });

  it('counts signals without saying who caused them', async () => {
    const user = await api.user();
    await api.as(null).post('/auth/login', {
      email: user.email,
      password: 'Wrong-password-1',
    });
    await api.app.get(ServiceCountersService).flush();
    const rows = await api.sql('SELECT * FROM admin.service_counters');
    expect(rows.map((row) => row.metric)).toEqual(
      expect.arrayContaining(['area.auth', 'signal.login_failed', 'area.sos']),
    );
    expect(JSON.stringify(rows)).not.toMatch(/@|test\.invalid|127\.0/);
    const summary = await security.get('/admin/security/summary');
    expect(summary.body.data.signals).toContainEqual(
      expect.objectContaining({ signal: 'login_failed', last24h: 1 }),
    );
    expect((await support.get('/admin/security/summary')).status).toBe(403);
  });

  it('forgets the incidents and restrictions of an erased account', async () => {
    const { a, b } = await family();
    const incident = await confirmed(a, b);
    await decide(boss, (await propose(incident)).body.data.ref);
    await api.sql(
      `UPDATE profiles SET account_status = 'pending_deletion', deletion_requested_at = now() - interval '31 days',
         deletion_due_at = now() - interval '1 day' WHERE id = $1`,
      [b.id],
    );
    const { AccountErasureRepository } =
      await import('../../src/modules/account/account-erasure.repository.js');
    await api.app.get(AccountErasureRepository).erase(b.id, new Date());
    for (const table of ['security_incidents', 'restrictions', 'approvals']) {
      expect(
        await api.sql(`SELECT 1 FROM admin.${table} WHERE user_id = $1`, [
          b.id,
        ]),
      ).toEqual([]);
    }
  });
});
