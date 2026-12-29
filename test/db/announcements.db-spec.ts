import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { AnnouncementSenderService } from '../../src/modules/admin/announcements/announcement-sender.service';
import { ServiceCountersService } from '../../src/modules/metrics/service-counters.service';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { type Browser, TestApi, uuid } from './harness';

type Staff = Awaited<ReturnType<TestApi['signedIn']>>;

const text = {
  category: 'maintenance',
  titleVi: 'Bảo trì đêm nay',
  bodyVi: 'SafeNet bảo trì từ 23 giờ đến 24 giờ. SOS vẫn hoạt động.',
  titleEn: 'Maintenance tonight',
  bodyEn:
    'SafeNet is under maintenance from 11 pm to midnight. SOS keeps working.',
  link: 'help',
  sendAt: null as string | null,
};

describe('announcements and health (real PostgreSQL)', () => {
  let api: TestApi;
  let boss: Staff;
  let boss2: Staff;
  let sender: AnnouncementSenderService;

  const draft = async (extra: object = {}) => {
    const reply = await boss.post('/admin/announcements', {
      ...text,
      ...extra,
    });
    if (reply.status !== 201) throw new Error(reply.text);
    return reply.body.data;
  };
  const submit = async (item: { ref: string; revision: number }) => {
    const reply = await boss.post(`/admin/announcements/${item.ref}/submit`, {
      clientRequestId: uuid(),
      revision: item.revision,
    });
    if (reply.status !== 201) throw new Error(reply.text);
    return reply.body.data.ref as string;
  };
  const decide = async (who: Browser, approval: string, extra: object = {}) => {
    const seen = await boss.get(`/admin/approvals/${approval}`);
    return who.post(`/admin/approvals/${approval}/decision`, {
      payloadHash: seen.body.data.payloadHash,
      decision: 'approve',
      ...extra,
    });
  };
  const approved = async (extra: object = {}) => {
    const item = await draft(extra);
    const reply = await decide(boss2, await submit(item));
    if (reply.status !== 200) throw new Error(reply.text);
    return item.ref as string;
  };
  const read = async (ref: string) =>
    (await boss.get(`/admin/announcements/${ref}`)).body.data;
  const received = (ref: string) =>
    api.sql(
      `SELECT n.recipient_user_id AS id, n.title, n.metadata FROM notifications n
       JOIN admin.announcements a ON a.id = n.related_id WHERE a.ref = $1`,
      [ref],
    );

  beforeAll(async () => {
    api = await TestApi.start();
    boss = await api.signedIn('super_admin');
    boss2 = await api.signedIn('super_admin');
    sender = api.app.get(AnnouncementSenderService);
  });
  afterAll(() => api?.stop());

  it('takes a second Super Admin, and sends each person one, in their language', async () => {
    const vi = await api.user();
    const en = await api.user();
    const leaving = await api.user();
    await api.sql(
      `INSERT INTO user_settings (user_id, language) VALUES ($1, 'en')
       ON CONFLICT (user_id) DO UPDATE SET language = 'en'`,
      [en.id],
    );
    await api.sql(
      `UPDATE profiles SET account_status = 'pending_deletion',
         deletion_due_at = now() + interval '30 days' WHERE id = $1`,
      [leaving.id],
    );
    const item = await draft();
    await sender.runDue();
    expect(await received(item.ref)).toHaveLength(0);

    const approval = await submit(item);
    expect((await decide(boss, approval)).body.error.code).toBe(
      'ADMIN_SELF_APPROVAL',
    );
    await sender.runDue();
    expect(await received(item.ref)).toHaveLength(0);

    expect((await decide(boss2, approval)).status).toBe(200);
    expect((await read(item.ref)).status).toBe('scheduled');
    await sender.runDue();
    await sender.runDue();
    const rows = await received(item.ref);
    expect(rows.map((row) => row.id).sort()).toEqual([vi.id, en.id].sort());
    expect(rows.find((row) => row.id === en.id).title).toBe(text.titleEn);

    const done = await read(item.ref);
    expect(done).toMatchObject({
      status: 'sent',
      mayCancel: false,
      figures: { recipients: 2, pushesAccepted: 0, pushesWaiting: 0 },
    });
    // Totals only: nobody who got it can be read from the reply.
    expect(JSON.stringify(done)).not.toContain(vi.id);

    const inbox = await vi.api.get('/notifications');
    expect(inbox.body.data[0]).toMatchObject({
      type: 'announcement',
      title: text.titleVi,
      metadata: { link: 'help' },
    });
  });

  it('goes on where a crash stopped it, without a second copy', async () => {
    for (let i = 0; i < 30; i++) await api.user();
    const [{ count }] = await api.sql(
      `SELECT count(*)::int FROM profiles WHERE account_status = 'active'`,
    );
    const ref = await approved();
    const notifications = api.app.get(NotificationsService);
    const crash = jest
      .spyOn(notifications, 'publishCommitted')
      .mockRejectedValueOnce(new Error('stopped'));
    await sender.runDue();
    crash.mockRestore();
    expect((await read(ref)).status).toBe('sending');
    expect(await received(ref)).toHaveLength(25);
    expect((await boss.post(`/admin/announcements/${ref}/cancel`)).status).toBe(
      409,
    );

    await Promise.all([sender.runDue(), sender.runDue()]);
    const people = (await received(ref)).map((row) => row.id);
    expect(people).toHaveLength(count);
    expect(new Set(people).size).toBe(count);
    expect((await read(ref)).figures.recipients).toBe(count);
  });

  it('waits for its time and can be cancelled until then', async () => {
    const sendAt = new Date(Date.now() + 3_600_000);
    const later = await approved({ sendAt: sendAt.toISOString() });
    const dropped = await approved({ sendAt: sendAt.toISOString() });
    expect(
      (await boss2.post(`/admin/announcements/${dropped}/cancel`)).body.data
        .status,
    ).toBe('cancelled');
    await sender.runDue();
    expect(await received(later)).toHaveLength(0);
    await sender.runDue(new Date(sendAt.getTime() + 1_000));
    expect((await received(later)).length).toBeGreaterThan(0);
    expect(await received(dropped)).toHaveLength(0);
  });

  it('sends nothing but the approved text', async () => {
    const item = await draft();
    const approval = await submit(item);
    // Nobody can change it under the eyes of the approver.
    const edit = () =>
      boss.put(`/admin/announcements/${item.ref}`, {
        ...text,
        titleVi: 'Một tiêu đề khác',
        revision: 1,
      });
    expect((await edit()).status).toBe(409);
    const refused = await decide(boss2, approval, {
      decision: 'reject',
      reasonCode: 'unclear_content',
    });
    expect(refused.body.data.status).toBe('rejected');
    // Refused, it is a draft again; the old revision then no longer counts.
    const edited = await edit();
    expect(edited.body.data).toMatchObject({ revision: 2, mayEdit: true });
    expect((await edit()).status).toBe(409);
    expect(
      (
        await boss.post(`/admin/announcements/${item.ref}/submit`, {
          clientRequestId: uuid(),
          revision: 1,
        })
      ).status,
    ).toBe(409);

    // Even a change made in the database itself stops it.
    const ref = await approved();
    await api.sql(
      `UPDATE admin.announcements SET body_vi = 'Nội dung bị sửa' WHERE ref = $1`,
      [ref],
    );
    await sender.runDue();
    expect(await received(ref)).toHaveLength(0);
    expect((await read(ref)).status).toBe('cancelled');
    const [audit] = await api.sql(
      `SELECT result FROM admin.audit_logs WHERE object_ref = $1 AND reason_code = 'not_as_approved'`,
      [ref],
    );
    expect(audit.result).toBe('denied');
  });

  it('refuses links, targeting and past times', async () => {
    for (const extra of [
      { bodyVi: 'Bấm vào https://example.com để cập nhật' },
      { bodyEn: 'Write to help@example.com for the update' },
      { titleVi: 'Hai\ndòng chữ' },
      { link: 'https://example.com' },
      { category: 'promotion' },
      { sendAt: new Date(Date.now() - 60_000).toISOString() },
      { audience: { minAge: 60 } },
      { recipients: [uuid()] },
    ]) {
      const reply = await boss.post('/admin/announcements', {
        ...text,
        ...extra,
      });
      expect([JSON.stringify(extra), reply.status]).toEqual([
        JSON.stringify(extra),
        400,
      ]);
    }
  });

  it('is for Super Admins, and asks for the code again before submitting', async () => {
    const item = await draft();
    for (const role of ['support', 'security', 'auditor'] as const) {
      const other = await api.signedIn(role);
      expect((await other.get('/admin/announcements')).status).toBe(403);
      expect((await other.post('/admin/announcements', text)).status).toBe(403);
      expect(
        (await other.post(`/admin/announcements/${item.ref}/cancel`)).status,
      ).toBe(403);
      expect((await other.get('/admin/health')).status).toBe(200);
    }
    await api.sql(
      `UPDATE admin.sessions SET step_up_at = now() - interval '1 hour' WHERE staff_id = $1`,
      [boss.staff.id],
    );
    const reply = await boss.post(`/admin/announcements/${item.ref}/submit`, {
      clientRequestId: uuid(),
      revision: 1,
    });
    expect(reply.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    await boss.stepUp(boss.staff.email);
  });

  it('keeps announcements out of the way of alerts', async () => {
    const user = await api.user();
    const [device] = await api.sql(
      `INSERT INTO devices (user_id, device_identifier, device_type, fcm_token, is_active)
       VALUES ($1, gen_random_uuid()::text, 'android', repeat('t', 140), true) RETURNING id`,
      [user.id],
    );
    const waiting = async (type: string, due: string) => {
      const [{ id }] = await api.sql(
        `INSERT INTO notifications (recipient_user_id, notification_type, title, message)
         VALUES ($1, $2, 'x', 'x') RETURNING id`,
        [user.id, type],
      );
      const [row] = await api.sql(
        `INSERT INTO notification_deliveries (notification_id, device_id, next_attempt_at)
         VALUES ($1, $2, now() - $3::interval) RETURNING id`,
        [id, device.id, due],
      );
      return row.id as string;
    };
    const news = await waiting('announcement', '1 hour');
    const alert = await waiting('reminder_missed', '1 minute');
    const state = async (id: string) =>
      (
        await api.sql(
          'SELECT status FROM notification_deliveries WHERE id = $1',
          [id],
        )
      )[0].status;
    const notifications = api.app.get(NotificationsService);
    await notifications.retryDueDeliveries(new Date(), 1);
    expect([await state(alert), await state(news)]).toEqual([
      'failed',
      'pending',
    ]);
    await sender.runDue();
    expect(await state(news)).toBe('failed');
  });

  it('reports measurements, and says so where there are none', async () => {
    await api.sql('DELETE FROM admin.service_counters');
    const counters = api.app.get(ServiceCountersService);
    await counters.flush();
    await api.sql('DELETE FROM admin.service_counters');
    for (let i = 0; i < 10; i++) {
      counters.add('area.sos', { failed: i < 4, durationMs: 100 });
    }
    await counters.flush();
    const { data } = (await boss.get('/admin/health')).body;
    const area = (name: string) =>
      data.areas.find((row: { area: string }) => row.area === name);
    expect(area('sos')).toEqual({
      area: 'sos',
      state: 'trouble',
      lastHour: { requests: 10, failed: 4, averageMs: 100, slowestMs: 100 },
      last24h: { requests: 10, failed: 4, averageMs: 100, slowestMs: 100 },
    });
    expect(area('falls')).toEqual({
      area: 'falls',
      state: 'no_data',
      lastHour: null,
      last24h: null,
    });
    expect(data.services).toMatchObject({
      database: { state: 'ok' },
      auth: { state: 'ok' },
      cameras: { state: 'no_data', latencyMs: null },
      cameraGateway: { state: 'no_data', heardAt: null, problems: [] },
      cameraAi: { state: 'no_data', heardAt: null, problems: [] },
      push: { state: 'no_data', configured: false },
      realtime: { state: 'no_data' },
    });
    expect(data.hours).toHaveLength(24);
    expect(data.hours[0].measured).toBe(false);
    expect(data.hours.at(-1)).toMatchObject({ requests: 10, measured: true });
  });

  it('tells a Super Admin what the camera services report', async () => {
    const token = 'camera-service-token-of-this-test-only';
    api.app.get(ConfigService).set('cameras.serviceToken', token);
    const beat = (body: object, bearer = token) =>
      request(api.app.getHttpServer())
        .post('/api/v1/internal/cameras/heartbeat')
        .set('Authorization', `Bearer ${bearer}`)
        .send(body);
    const ai = {
      service: 'ai',
      reading: 1,
      slow: 0,
      crashes24h: 2,
      pendingAlerts: 0,
      oldestPendingSeconds: 0,
      lostAlerts24h: 0,
    };
    const gateway = { service: 'gateway', streams: 1, diskFreePercent: 55 };
    expect((await beat(ai, 'wrong')).status).toBe(401);
    expect((await beat({ ...ai, cameraId: uuid() })).status).toBe(400);
    expect((await beat(ai)).status).toBe(204);
    expect((await beat(gateway)).status).toBe(204);
    const { services } = (await boss.get('/admin/health')).body.data;
    expect(services.cameraAi).toMatchObject({
      state: 'trouble',
      problems: [{ code: 'crashed', count: 2 }],
    });
    expect(services.cameraGateway).toMatchObject({ state: 'ok', problems: [] });
    const work = (await boss.get('/admin/dashboard/work')).body.data;
    expect(work.system).toBe(1);
  });
});
