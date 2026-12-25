import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { startFakeGoTrue, totp } from './fake-gotrue.cjs';

export { totp };
export const ORIGIN = 'http://localhost:5173';
export const PASSWORD = 'Test-only-password-1';
export type Role = 'super_admin' | 'support' | 'security' | 'auditor';

interface FakeGoTrue {
  url: string;
  calls: string[];
  createUser(input: object): Promise<string>;
  issue(
    userId: string,
    sessionId: string,
    aal: string,
    overrides?: object,
  ): { access_token: string };
  secretOf(userId: string): Promise<string>;
  stop(): Promise<void>;
}

export interface Reply {
  status: number;
  body: any;
  text: string;
  headers: Record<string, string>;
}

const connection = (user: string, database: string) =>
  `postgresql://${user}:test-only@127.0.0.1:${process.env.TEST_PG_PORT}/${database}`;

/** The whole API on a database of its own, with a stand-in for Supabase Auth. */
export class TestApi {
  app!: NestExpressApplication;
  auth!: FakeGoTrue;
  /** Test set-up and checks, as the database's owner role. */
  db!: Client;
  mails: { to: string; subject: string; text: string; html: string }[] = [];
  private name = `t_${randomBytes(6).toString('hex')}`;

  static async start(env: Record<string, string> = {}) {
    const api = new TestApi();
    const admin = new Client({
      connectionString: connection('supabase_admin', 'postgres'),
    });
    await admin.connect();
    // One at a time: a template cannot be copied twice at once.
    await admin.query('SELECT pg_advisory_lock(1)');
    await admin.query(`CREATE DATABASE ${api.name} TEMPLATE safenet_template`);
    await admin.query('SELECT pg_advisory_unlock(1)');
    await admin.end();
    const url = connection('postgres', api.name);
    api.db = new Client({ connectionString: url });
    await api.db.connect();
    api.auth = (await startFakeGoTrue(url)) as FakeGoTrue;

    // The API looks for .env in the current folder: there is none here, so a
    // developer's real values cannot reach a test.
    process.chdir(__dirname);
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: url,
      ADMIN_DATABASE_URL: '',
      SUPABASE_URL: api.auth.url,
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
      SUPPORT_EMAIL: 'support@test.invalid',
      ADMIN_PORTAL_ENABLED: 'true',
      ADMIN_WEB_ORIGINS: ORIGIN,
      ADMIN_DATA_KEY: randomBytes(32).toString('base64'),
      ADMIN_STATS_MIN_GROUP: '1',
      ADMIN_ACCOUNT_LOCK_ENABLED: 'false',
      RATING_MIN_AGE: '18',
      ...env,
    });
    const { AppModule } = await import('../../src/app.module.js');
    const { MailService } =
      await import('../../src/infrastructure/mail/mail.service.js');
    const { ThrottlerGuard } = await import('@nestjs/throttler');
    jest
      .spyOn(ThrottlerGuard.prototype as any, 'handleRequest')
      .mockResolvedValue(true);
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({
        available: true,
        send: (
          to: string,
          mail: { subject: string; text: string; html: string },
        ) => {
          api.mails.push({ to, ...mail });
          return Promise.resolve();
        },
      })
      .compile();
    api.app = module.createNestApplication<NestExpressApplication>();
    api.app.setGlobalPrefix('api/v1');
    await api.app.init();
    return api;
  }

  async stop() {
    await this.app?.close();
    await this.auth?.stop();
    await this.db?.end();
  }

  async sql<T = any>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await this.db.query<any>(text, values)).rows;
  }

  /** An app user with a signed-in session, as the mobile app would have. */
  async user(
    input: { email?: string; dateOfBirth?: string; name?: string } = {},
  ) {
    const email =
      input.email ?? `u${randomBytes(5).toString('hex')}@test.invalid`;
    const id = await this.auth.createUser({
      email,
      password: PASSWORD,
      user_metadata: {
        full_name: input.name ?? 'Người Dùng Thử',
        date_of_birth: input.dateOfBirth ?? '1990-01-15',
      },
    });
    const [session] = await this.sql<{ id: string }>(
      `INSERT INTO auth.sessions (user_id, aal) VALUES ($1, 'aal1') RETURNING id`,
      [id],
    );
    const token = this.auth.issue(id, session.id, 'aal1').access_token;
    return { id, email, token, sessionId: session.id, api: this.as(token) };
  }

  /** The mobile API with [token]. */
  as(token: string | null) {
    const send =
      (method: 'get' | 'post' | 'put' | 'patch' | 'delete') =>
      async (path: string, body?: object): Promise<Reply> => {
        const call = request(this.app.getHttpServer())[method](
          `/api/v1${path}`,
        );
        if (token) void call.set('Authorization', `Bearer ${token}`);
        return await call.send(body);
      };
    return {
      get: send('get'),
      post: send('post'),
      put: send('put'),
      patch: send('patch'),
      delete: send('delete'),
    };
  }

  /** A browser with no session yet. */
  browser() {
    return new Browser(this);
  }

  /** An activated staff member who has not signed in. */
  async staff(role: Role, name = `Nhân viên ${role}`) {
    const email = `s${randomBytes(5).toString('hex')}@staff.invalid`;
    const token = randomBytes(32).toString('base64url');
    const { createHash } = await import('node:crypto');
    const [row] = await this.sql<{ id: string; code: string }>(
      `INSERT INTO admin.staff (email, display_name, role) VALUES ($1, $2, $3)
       RETURNING id, code`,
      [email, name, role],
    );
    await this.sql(
      `INSERT INTO admin.staff_invites (staff_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')`,
      [row.id, createHash('sha256').update(token).digest('hex')],
    );
    const accepted = await this.browser().post('/admin/auth/invites/accept', {
      token,
      password: PASSWORD,
    });
    if (accepted.status !== 204) throw new Error(accepted.text);
    const [{ auth_subject: subject }] = await this.sql(
      'SELECT auth_subject FROM admin.staff WHERE id = $1',
      [row.id],
    );
    return { ...row, email, subject: subject as string };
  }

  /** A staff member signed in with both factors. */
  async signedIn(role: Role) {
    const staff = await this.staff(role);
    const browser = this.browser();
    await browser.signIn(staff.email);
    return Object.assign(browser, { staff });
  }
}

/** Keeps the cookie and the CSRF token, as the admin page does. */
export class Browser {
  cookie = '';
  csrf = '';
  origin: string | null = ORIGIN;

  constructor(private readonly api: TestApi) {}

  async send(
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const call = request(this.api.app.getHttpServer())[method](
      `/api/v1${path}`,
    );
    if (this.cookie) void call.set('Cookie', this.cookie);
    if (this.csrf) void call.set('x-csrf-token', this.csrf);
    if (this.origin) void call.set('Origin', this.origin);
    for (const [name, value] of Object.entries(headers)) {
      void call.set(name, value);
    }
    const reply = (await call.send(body)) as Reply;
    const [set] = (reply.headers['set-cookie'] as unknown as string[]) ?? [];
    if (set) this.cookie = set.split(';')[0];
    if (reply.body?.data?.csrfToken) this.csrf = reply.body.data.csrfToken;
    return reply;
  }

  get = (path: string) => this.send('get', path);
  post = (path: string, body: object = {}) => this.send('post', path, body);
  put = (path: string, body: object = {}) => this.send('put', path, body);
  patch = (path: string, body: object = {}) => this.send('patch', path, body);
  delete = (path: string) => this.send('delete', path);

  password(email: string, password = PASSWORD) {
    return this.post('/admin/auth/sign-in', { email, password });
  }

  /** Both steps; enrols an authenticator the first time. */
  async signIn(email: string) {
    const first = await this.password(email);
    if (first.status !== 200) throw new Error(first.text);
    if (first.body.data.step === 'enroll') {
      const enrolled = await this.post('/admin/auth/mfa/enroll');
      if (enrolled.status !== 200) throw new Error(enrolled.text);
    }
    const second = await this.post('/admin/auth/mfa/verify', {
      code: await this.code(email),
    });
    if (second.status !== 200) throw new Error(second.text);
  }

  async stepUp(email: string) {
    return this.post('/admin/auth/step-up', { code: await this.code(email) });
  }

  private async code(email: string) {
    const [{ auth_subject: subject }] = await this.api.sql(
      'SELECT auth_subject FROM admin.staff WHERE email = $1',
      [email],
    );
    return totp(await this.api.auth.secretOf(subject as string));
  }
}

export const uuid = randomUUID;
