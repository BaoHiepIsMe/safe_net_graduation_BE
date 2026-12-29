import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { type Browser, type Role, TestApi, uuid } from './harness';

type Staff = Awaited<ReturnType<TestApi['signedIn']>>;

const ROLES: Role[] = ['super_admin', 'support', 'security', 'auditor'];

/**
 * Who may call what, written down apart from the code that decides it. S:
 * Super Admin, H: Support, A: Security, K: Auditor.
 */
const EXPECTED: Record<string, string> = {
  'GET /dashboard': 'SHAK',
  'GET /dashboard/work': 'SHAK',
  'GET /accounts': 'SHA',
  'POST /accounts/search': 'SHA',
  'GET /accounts/{ref}': 'SHA',
  'POST /accounts/{ref}/guidance': 'SH',
  'GET /deletion-requests': 'SH',
  'GET /tickets': 'SH',
  'GET /tickets/queue': 'S',
  'GET /tickets/{ref}': 'SH',
  'POST /tickets/{ref}/assign': 'S',
  'POST /tickets/{ref}/replies': 'SH',
  'POST /tickets/{ref}/notes': 'SH',
  'POST /tickets/{ref}/escalate': 'SH',
  'PATCH /tickets/{ref}': 'SH',
  'GET /ratings/summary': 'SH',
  'GET /ratings/comments': 'SH',
  'PATCH /ratings/comments/{ref}/status': 'SH',
  'GET /security/summary': 'SA',
  'GET /security/incidents': 'SA',
  'GET /security/incidents/queue': 'S',
  'POST /security/incidents': 'SA',
  'GET /security/incidents/{ref}': 'SA',
  'PATCH /security/incidents/{ref}': 'SA',
  'POST /security/incidents/{ref}/notes': 'SA',
  'POST /security/incidents/{ref}/account': 'SA',
  'POST /security/incidents/{ref}/assign': 'S',
  'POST /security/incidents/{ref}/revoke-sessions': 'A',
  'GET /restrictions': 'SA',
  'GET /restrictions/{ref}': 'SA',
  'POST /restrictions': 'SA',
  'POST /restrictions/{ref}/lift': 'SA',
  'GET /approvals': 'SA',
  'GET /approvals/{ref}': 'SA',
  'POST /approvals/{ref}/decision': 'S',
  'POST /approvals/{ref}/withdraw': 'SA',
  'GET /announcements': 'S',
  'POST /announcements': 'S',
  'GET /announcements/{ref}': 'S',
  'PUT /announcements/{ref}': 'S',
  'POST /announcements/{ref}/submit': 'S',
  'POST /announcements/{ref}/cancel': 'S',
  'GET /health': 'SHAK',
  'GET /staff': 'S',
  'GET /staff/roles': 'S',
  'POST /staff/invites': 'S',
  'GET /staff/{code}': 'S',
  'POST /staff/{code}/role': 'S',
  'POST /staff/{code}/disable': 'S',
  'POST /staff/{code}/restore': 'S',
  'POST /staff/{code}/resend-invite': 'S',
  'GET /audit': 'SHAK',
  'GET /audit/integrity': 'SK',
  'GET /me': 'SHAK',
};
/** Ends sessions or signs in; covered by the sign-in tests. */
const SIGN_IN = [
  'GET /auth/session',
  'POST /auth/sign-in',
  'POST /auth/mfa/enroll',
  'POST /auth/mfa/verify',
  'POST /auth/step-up',
  'POST /auth/sign-out',
  'POST /auth/invites/accept',
  'POST /me/sessions/end-others',
];
const LETTER = { super_admin: 'S', support: 'H', security: 'A', auditor: 'K' };

/** Stands in every field the portal must never show. */
const MARK = 'DAUVET7Q';

describe('boundaries of the portal (real PostgreSQL)', () => {
  let api: TestApi;
  let staff: Record<Role, Staff>;
  const printed: string[] = [];

  const call = (who: Browser, route: string) => {
    const [method, path] = route.split(' ');
    const at = `/admin${path
      .replace('{ref}', 'ZZ-222222')
      .replace('{code}', 'NV-22222222')}`;
    if (method === 'GET') return who.get(at);
    return method === 'POST'
      ? who.post(at, {})
      : method === 'PUT'
        ? who.put(at, {})
        : who.patch(at, {});
  };

  beforeAll(async () => {
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream);
      jest.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        printed.push(String(chunk));
        return write(chunk as string);
      });
    }
    api = await TestApi.start();
    staff = {} as Record<Role, Staff>;
    for (const role of ROLES) staff[role] = await api.signedIn(role);
  }, 60_000);
  afterAll(async () => {
    await api?.stop();
    jest.restoreAllMocks();
  });

  it('knows every route there is', () => {
    const document = SwaggerModule.createDocument(
      api.app,
      new DocumentBuilder().build(),
    );
    const routes = Object.entries(document.paths)
      .filter(([path]) => path.startsWith('/api/v1/admin'))
      .flatMap(([path, methods]) =>
        Object.keys(methods).map(
          (method) =>
            `${method.toUpperCase()} ${path.replace('/api/v1/admin', '')}`,
        ),
      );
    expect(routes.sort()).toEqual(
      [...Object.keys(EXPECTED), ...SIGN_IN].sort(),
    );
  });

  it('opens each route to its roles only', async () => {
    const wrong: string[] = [];
    for (const [route, roles] of Object.entries(EXPECTED)) {
      for (const role of ROLES) {
        const { status, body } = await call(staff[role], route);
        const refused = status === 403 && body.error?.code === 'ACCESS_DENIED';
        if (status === 401 || refused === roles.includes(LETTER[role])) {
          wrong.push(`${route} ${role}: ${status} ${body.error?.code}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('opens no route to guests, app users or half a sign-in', async () => {
    const guest = api.browser();
    const half = api.browser();
    await half.password(staff.super_admin.staff.email);
    const user = await api.user();
    const wrong: string[] = [];
    for (const route of Object.keys(EXPECTED)) {
      const [method, path] = route.split(' ');
      const at = `/admin${path.replace(/\{\w+\}/, 'NV-22222222')}`;
      const send = { GET: 'get', POST: 'post', PUT: 'put', PATCH: 'patch' }[
        method
      ] as 'get';
      const statuses = [
        (await call(guest, route)).status,
        (await call(half, route)).status,
        (await user.api[send](at)).status,
      ];
      // A write from the app also lacks the page's origin.
      if (statuses.some((status) => status !== 401 && status !== 403)) {
        wrong.push(`${route}: ${statuses.join()}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('shows no private value in any answer, error, audit row, log or mail', async () => {
    const { a, b, incident, ticket, account, approval } = await story();
    // The bell counts what waits for the caller, and only that.
    const waiting = async (role: Role) =>
      (await staff[role].get('/admin/dashboard/work')).body.data;
    expect(await waiting('super_admin')).toEqual({
      approvals: 1,
      // Only what nobody has been given.
      tickets: 0,
      feedback: 0,
      incidents: 0,
      system: 0,
    });
    expect(await waiting('support')).toEqual({ tickets: 1, feedback: 1 });
    expect(await waiting('security')).toEqual({ incidents: 1 });
    expect(await waiting('auditor')).toEqual({});
    const { audit7d } = (await staff.auditor.get('/admin/dashboard')).body.data;
    // The one failure: an invite sent again to a code nobody has.
    expect(audit7d).toMatchObject({ failed: 1, staff: 4 });
    expect(audit7d.done).toBeGreaterThan(0);
    expect(audit7d.denied).toBeGreaterThan(0);

    const forbidden = new RegExp(
      [
        MARK,
        a.id,
        b.id,
        a.email,
        b.email,
        '10.77711',
        '106.88822',
        '1979-03-17',
      ]
        .map((text) => text.replaceAll('.', '\\.'))
        .join('|'),
      'i',
    );
    const reads = Object.keys(EXPECTED).filter((route) =>
      route.startsWith('GET'),
    );
    const refs = [ticket, incident, account, approval];
    const leaks: string[] = [];
    let answers = 0;
    for (const role of ROLES) {
      for (const route of reads) {
        const path = `/admin${route.slice(4)}`;
        const paths = path.includes('{')
          ? [...refs, staff.support.staff.code, `${MARK}`].map((ref) =>
              path.replace(/\{\w+\}/, ref),
            )
          : [path];
        for (const each of paths) {
          const reply = await staff[role].get(each);
          if (reply.status === 200) answers++;
          const found = forbidden.exec(reply.text);
          if (found) leaks.push(`${role} ${each}: ${found[0]}`);
        }
      }
      // A search that finds nothing, and one that is refused.
      for (const body of [
        { by: 'email', value: a.email, ref: ticket },
        { by: 'name', value: MARK },
      ]) {
        const reply = await staff[role].post('/admin/accounts/search', body);
        if (forbidden.test(reply.text)) leaks.push(`${role} search`);
      }
    }
    expect(answers).toBeGreaterThan(30);
    expect(leaks).toEqual([]);

    const audit = await api.sql(
      'SELECT string_agg(l::text, chr(10)) AS all FROM admin.audit_logs l',
    );
    expect(audit[0].all).not.toMatch(forbidden);
    expect(printed.join('')).not.toMatch(forbidden);
    // Its author's own words come back to nobody by mail either.
    expect(JSON.stringify(api.mails)).not.toMatch(new RegExp(MARK));
  }, 90_000);

  /** Two relatives with a full private life, a ticket and an incident. */
  async function story() {
    const a = await api.user({
      name: `Tên ${MARK}`,
      dateOfBirth: '1979-03-17',
    });
    const b = await api.user({
      name: `Tên ${MARK}`,
      dateOfBirth: '1979-03-17',
    });
    const [family, conversation, device, location] = [
      uuid(),
      uuid(),
      uuid(),
      uuid(),
    ];
    await api.sql(`BEGIN;
      UPDATE profiles SET avatar_url = 'https://x.invalid/${MARK}.png', gender = '${MARK}'
        WHERE id IN ('${a.id}', '${b.id}');
      INSERT INTO families (id, family_name, owner_user_id, invite_code) VALUES ('${family}', 'Nhà ${MARK}', '${a.id}', '${MARK}');
      INSERT INTO family_members (family_id, user_id, family_label, display_name, status, can_manage_care)
      VALUES ('${family}', '${a.id}', 'other', '${MARK}', 'accepted', true), ('${family}', '${b.id}', 'other', '${MARK}', 'accepted', true);
      COMMIT`);
    await api.sql(`
      INSERT INTO devices (id, user_id, device_name, device_type, device_identifier, fcm_token)
      VALUES ('${device}', '${a.id}', 'Máy ${MARK}', 'android', gen_random_uuid(), repeat('${MARK}', 20));
      INSERT INTO locations (id, user_id, device_id, latitude, longitude, recorded_at)
      VALUES ('${location}', '${a.id}', '${device}', 10.77711, 106.88822, now());
      INSERT INTO cameras (family_id, created_by, camera_name, location_name, stream_url)
      VALUES ('${family}', '${a.id}', 'Cam ${MARK}', 'Phòng ${MARK}', 'rtsp://u:${MARK}@x.invalid/1');
      INSERT INTO conversations (id, family_id, title, creator_user_id, conversation_type)
      VALUES ('${conversation}', '${family}', 'Nhóm ${MARK}', '${a.id}', 'group');
      INSERT INTO conversation_members (conversation_id, user_id)
      VALUES ('${conversation}', '${a.id}'), ('${conversation}', '${b.id}');
      INSERT INTO messages (conversation_id, sender_id, client_message_id, request_fingerprint, message_type, content)
      VALUES ('${conversation}', '${a.id}', gen_random_uuid(), repeat('0', 64), 'text', 'Tin ${MARK}');
      INSERT INTO reminders (family_id, created_by, title, start_time, repeat_type)
      VALUES ('${family}', '${a.id}', 'Thuốc ${MARK}', now(), 'once');
      INSERT INTO sos_contacts (owner_user_id, contact_name, phone, priority)
      VALUES ('${a.id}', 'Bác ${MARK}', '+84911222333', 1);
      INSERT INTO sos_events (actor_user_id, client_request_id, request_fingerprint, family_id, latitude, longitude,
        location_accuracy, location_recorded_at, status, note)
      VALUES ('${a.id}', gen_random_uuid(), repeat('0', 64), '${family}', 10.77711, 106.88822, 5, now(), 'active', 'SOS ${MARK}')`);

    const { ref: ticket } = (
      await a.api.post('/me/tickets', {
        clientRequestId: uuid(),
        category: 'abuse',
        description: 'Có người làm phiền tôi nhiều lần',
      })
    ).body.data;
    await staff.support.get(`/admin/tickets/${ticket}`);
    const { ref: incident } = (
      await staff.support.post(`/admin/tickets/${ticket}/escalate`, {
        kind: 'harassment',
        summary: 'Người gửi báo bị làm phiền',
      })
    ).body.data;
    await staff.security.post(`/admin/security/incidents/${incident}/account`, {
      by: 'email',
      value: b.email,
    });
    for (const [from, status] of [
      ['new', 'investigating'],
      ['investigating', 'confirmed'],
    ]) {
      await staff.security.patch(`/admin/security/incidents/${incident}`, {
        from,
        status,
      });
    }
    const proposed = await staff.security.post('/admin/restrictions', {
      clientRequestId: uuid(),
      incident,
      level: 'feature',
      feature: 'chat_send',
      days: 7,
      reasonCode: 'harassment',
      rationale: 'Báo cáo trùng với tín hiệu',
    });
    if (proposed.status !== 201) throw new Error(proposed.text);
    await a.api.put('/me/app-rating', {
      stars: 2,
      highlights: [],
      comment: 'Ứng dụng chạy chậm',
      revision: null,
    });
    const read = await staff.security.get(
      `/admin/security/incidents/${incident}`,
    );
    return {
      a,
      b,
      ticket: ticket as string,
      incident: incident as string,
      account: read.body.data.accountRef as string,
      approval: proposed.body.data.ref as string,
    };
  }
});
