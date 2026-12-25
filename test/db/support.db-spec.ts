import { AdminWorkerService } from '../../src/modules/admin/worker/admin-worker.service';
import { type Browser, TestApi, uuid } from './harness';

type User = Awaited<ReturnType<TestApi['user']>>;
type Staff = Awaited<ReturnType<TestApi['signedIn']>>;

describe('support tickets and masked accounts (real PostgreSQL)', () => {
  let api: TestApi;
  let support: Staff;
  let boss: Staff;
  const create = async (user: User, extra: object = {}) =>
    user.api.post('/me/tickets', {
      clientRequestId: uuid(),
      category: 'app_error',
      description: 'Bản đồ không tải được trên điện thoại',
      ...extra,
    });
  const ticketOf = async (user: User, extra?: object) =>
    (await create(user, extra)).body.data.ref as string;

  beforeAll(async () => {
    api = await TestApi.start();
    support = await api.signedIn('support');
    boss = await api.signedIn('super_admin');
  }, 60_000);
  afterAll(() => api.stop());

  it('carries a ticket from the app to staff and back', async () => {
    const user = await api.user();
    const clientRequestId = uuid();
    const made = await create(user, { clientRequestId });
    expect(made.status).toBe(201);
    const { ref } = made.body.data;
    expect(ref).toMatch(/^HT-/);
    // A retry finds the same ticket; other content under that id is refused.
    expect((await create(user, { clientRequestId })).body.data.ref).toBe(ref);
    expect(
      (await create(user, { clientRequestId, category: 'privacy' })).status,
    ).toBe(409);

    const listed = await support.get('/admin/tickets?open=true');
    expect(listed.body.data).toEqual([
      expect.objectContaining({ ref, status: 'new', priority: 'normal' }),
    ]);
    await support.post(`/admin/tickets/${ref}/notes`, {
      body: 'GHI-CHU-NOI-BO',
    });
    const reply = {
      clientRequestId: uuid(),
      body: 'Bạn thử mở lại ứng dụng nhé',
    };
    const [one, two] = await Promise.all([
      support.post(`/admin/tickets/${ref}/replies`, reply),
      support.post(`/admin/tickets/${ref}/replies`, reply),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);

    const seen = await user.api.get(`/me/tickets/${ref}`);
    expect(seen.body.data.status).toBe('waiting_user');
    expect(
      seen.body.data.messages.map((message: any) => message.author),
    ).toEqual(['user', 'staff']);
    expect(seen.text).not.toMatch(/GHI-CHU|NV-|assignee|account/);

    await api.app.get(AdminWorkerService).runDue();
    const notices = await api.sql(
      'SELECT notification_type, title, message, metadata FROM notifications WHERE recipient_user_id = $1',
      [user.id],
    );
    expect(notices).toEqual([
      expect.objectContaining({
        notification_type: 'support_reply',
        metadata: { ticketRef: ref },
      }),
    ]);
    expect(JSON.stringify(notices)).not.toContain('mở lại');

    await user.api.post(`/me/tickets/${ref}/messages`, {
      clientRequestId: uuid(),
      body: 'Vẫn chưa được',
    });
    const back = await support.get(`/admin/tickets/${ref}`);
    expect(back.body.data).toMatchObject({
      status: 'in_progress',
      nextStatuses: ['waiting_user', 'resolved'],
    });
  });

  it('walks the statuses in order and closes for good', async () => {
    const user = await api.user();
    const ref = await ticketOf(user);
    const move = (from: string, status: string) =>
      support.patch(`/admin/tickets/${ref}`, { from, status });
    expect((await move('new', 'closed')).status).toBe(422);
    expect((await move('new', 'in_progress')).status).toBe(200);
    expect((await move('new', 'in_progress')).status).toBe(409);
    expect((await move('in_progress', 'resolved')).status).toBe(200);
    await api.sql(
      "UPDATE support_tickets SET resolved_at = now() - interval '8 days' WHERE ref = $1",
      [ref],
    );
    await api.app.get(AdminWorkerService).runDue();
    const late = await user.api.post(`/me/tickets/${ref}/messages`, {
      clientRequestId: uuid(),
      body: 'Còn ai không?',
    });
    expect(late.body.error.code).toBe('TICKET_CLOSED');
  });

  it('keeps users to their own tickets and out of secrets', async () => {
    const [a, b] = [await api.user(), await api.user()];
    const ref = await ticketOf(a);
    expect((await b.api.get(`/me/tickets/${ref}`)).status).toBe(404);
    expect(
      (
        await b.api.post(`/me/tickets/${ref}/messages`, {
          clientRequestId: uuid(),
          body: 'xin chào',
        })
      ).status,
    ).toBe(404);
    expect((await b.api.get('/me/tickets')).body.data).toEqual([]);
    const secret = await create(b, { description: 'Mã OTP là 482913 đó ạ' });
    expect(secret.status).toBe(400);
    expect(secret.text).not.toContain('482913');
    expect((await create(b, { userId: a.id })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await create(b)).status).toBe(201);
    expect((await create(b)).body.error.code).toBe('TICKET_LIMIT');
  });

  it('takes a reassigned ticket away from its previous owner at once', async () => {
    const user = await api.user();
    const ref = await ticketOf(user, { category: 'complaint' });
    const before = await support.get(`/admin/tickets/${ref}`);
    expect(before.status).toBe(200);
    const { accountRef } = before.body.data;
    expect((await support.get(`/admin/accounts/${accountRef}`)).status).toBe(
      200,
    );

    const other = await api.signedIn('support');
    // Dispatching shows codes and load, never words or accounts.
    const queue = await boss.get('/admin/tickets/queue?category=complaint');
    expect(Object.keys(queue.body.data[0]).sort()).toEqual([
      'assigneeCode',
      'category',
      'createdAt',
      'priority',
      'ref',
      'status',
      'updatedAt',
    ]);
    expect(queue.body.staff).toHaveLength(2);
    expect((await boss.get(`/admin/tickets/${ref}`)).status).toBe(403);

    const assign = (who: Browser) =>
      who.post(`/admin/tickets/${ref}/assign`, {
        staff: other.staff.code,
        reason: 'workload',
      });
    expect((await assign(other)).status).toBe(403);
    expect((await assign(boss)).status).toBe(200);
    expect((await assign(boss)).status).toBe(409);

    expect((await support.get(`/admin/tickets/${ref}`)).status).toBe(404);
    expect(
      (
        await support.post(`/admin/tickets/${ref}/replies`, {
          clientRequestId: uuid(),
          body: 'Vẫn trả lời được?',
        })
      ).status,
    ).toBe(404);
    expect((await support.get(`/admin/accounts/${accountRef}`)).status).toBe(
      404,
    );
    expect((await other.get(`/admin/tickets/${ref}`)).status).toBe(200);

    // Someone who leaves hands their work back.
    await api.sql("UPDATE admin.staff SET status = 'disabled' WHERE id = $1", [
      other.staff.id,
    ]);
    await api.app.get(AdminWorkerService).runDue();
    expect((await support.get(`/admin/tickets/${ref}`)).status).toBe(200);
  });

  it('masks accounts and only finds those of an assigned case', async () => {
    const user = await api.user({ email: 'marker.person@gmail.com' });
    await api.sql(
      "UPDATE profiles SET phone = '+84912345678', email_verified_at = now() WHERE id = $1",
      [user.id],
    );
    const stranger = await api.user({ email: 'stranger@gmail.com' });
    const caseRef = await ticketOf(user);
    const search = (body: object) =>
      support.post('/admin/accounts/search', body);

    const found = await search({
      by: 'email',
      value: ' Marker.Person@gmail.com ',
      caseRef,
    });
    expect(found.body.data).toMatchObject({
      email: 'm***@gmail.com',
      emailVerified: true,
      phone: '*******678',
      status: 'active',
    });
    const { ref } = found.body.data;
    expect(
      (await search({ by: 'phone', value: '0912345678', caseRef })).body.data
        .ref,
    ).toBe(ref);
    expect((await search({ by: 'ref', value: ref })).status).toBe(200);

    const missing = await search({
      by: 'email',
      value: 'no@one.invalid',
      caseRef,
    });
    const outside = await search({
      by: 'email',
      value: stranger.email,
      caseRef,
    });
    expect(missing.status).toBe(404);
    expect(outside.body).toEqual(missing.body);
    expect((await search({ by: 'email', value: user.email })).status).toBe(400);
    expect(
      (await search({ by: 'email', value: 'marker%', caseRef })).status,
    ).toBe(400);
    expect(
      (await boss.post('/admin/accounts/search', { by: 'ref', value: ref }))
        .status,
    ).toBe(403);
    // No standing view of everybody.
    expect((await boss.get('/admin/accounts')).body.data).toEqual([]);

    const audit = await api.sql(
      "SELECT * FROM admin.audit_logs WHERE action = 'accounts.search'",
    );
    expect(audit.some((row) => row.result === 'denied')).toBe(true);
    expect(JSON.stringify(audit)).not.toMatch(/marker|stranger|912345678|@/i);

    for (let i = 0; i < 30; i++) await search({ by: 'ref', value: ref });
    expect((await search({ by: 'ref', value: ref })).status).toBe(429);
  });

  it('masks short, missing and unusual contacts entirely', async () => {
    const [row] = await api.sql(`SELECT
      admin.mask_email('ab@gmail.com') a, admin.mask_email('nguyễn@công-ty.vn') b,
      admin.mask_email(NULL) c, admin.mask_email('@x') d, admin.mask_email('🙂🙂🙂@gmail.com') e,
      admin.mask_phone('12345') f, admin.mask_phone(NULL) g, admin.mask_phone('') h`);
    expect(row).toEqual({
      a: '***@gmail.com',
      b: 'n***@***',
      c: null,
      d: '***',
      e: '🙂***@gmail.com',
      f: '***',
      g: null,
      h: null,
    });
  });

  it('mails a guide only to the saved address, and not twice a day', async () => {
    const user = await api.user();
    const caseRef = await ticketOf(user, { category: 'access' });
    const { accountRef } = (await support.get(`/admin/tickets/${caseRef}`)).body
      .data;
    const send = (guidance: string, extra: object = {}) =>
      support.post(`/admin/accounts/${accountRef}/guidance`, {
        caseRef,
        guidance,
        ...extra,
      });
    await api.sql('DELETE FROM admin.mail_outbox');
    api.mails = [];
    // The address is not verified: the answer is the same, but only the
    // request to verify it goes out.
    const answers = [
      await send('recovery_guide'),
      await send('verify_email'),
      await send('verify_email'),
    ];
    expect(new Set(answers.map((reply) => reply.text))).toEqual(
      new Set([answers[0].text]),
    );
    expect((await send('verify_email', { to: 'x@evil.invalid' })).status).toBe(
      400,
    );
    await api.app.get(AdminWorkerService).runDue();
    expect(api.mails.map((mail) => mail.to)).toEqual([user.email]);
    expect(api.mails[0].text).not.toMatch(/https?:|\d{6}/);
  });

  it('shows a waiting deletion without its reason or any way to touch it', async () => {
    const user = await api.user();
    await ticketOf(user, { category: 'privacy' });
    await api.sql(
      `UPDATE profiles SET account_status = 'pending_deletion', deletion_reason = 'privacy',
         deletion_requested_at = now(), deletion_due_at = now() + interval '30 days' WHERE id = $1`,
      [user.id],
    );
    const reply = await support.get('/admin/deletion-requests');
    expect(reply.body.data).toHaveLength(1);
    expect(Object.keys(reply.body.data[0]).sort()).toEqual([
      'deletionDueOn',
      'deletionRequestedOn',
      'errorCode',
      'ref',
      'status',
    ]);
    const { ref } = reply.body.data[0];
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const tried = await support.send(
        method,
        `/admin/deletion-requests/${ref}`,
      );
      expect(tried.status).toBe(404);
    }
    expect((await boss.get('/admin/deletion-requests')).status).toBe(403);
  });
});
