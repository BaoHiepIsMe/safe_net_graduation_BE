// A stand-in for Supabase Auth in tests: the same HTTP endpoints SafeNet
// uses, real TOTP codes, and rows in auth.users / auth.sessions /
// auth.mfa_factors of the test database, as the real service would leave.
const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const pg = require('pg');

const KEY = 'test-only-signing-key';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b64 = (value) => Buffer.from(value).toString('base64url');

/** The six digits an authenticator app shows for [secret] now (RFC 6238). */
function totp(secret, at = Date.now()) {
  const bits = [...secret]
    .map((char) => BASE32.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac.at(-1) & 15;
  const number = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, '0');
}

async function startFakeGoTrue(databaseUrl, { port = 0 } = {}) {
  const db = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const refreshTokens = new Map();
  const challenges = new Map();
  /** Every path called, so tests can see what was (not) asked for. */
  const calls = [];
  let url = '';

  const sign = (claims) => {
    const body = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify(claims))}`;
    return `${body}.${createHmac('sha256', KEY).update(body).digest('base64url')}`;
  };
  const issue = (userId, sessionId, aal, overrides = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const refresh = randomBytes(12).toString('hex');
    refreshTokens.set(refresh, { userId, sessionId });
    return {
      access_token: sign({
        sub: userId,
        session_id: sessionId,
        aal,
        iss: `${url}/auth/v1`,
        aud: 'authenticated',
        role: 'authenticated',
        iat: now,
        exp: now + 3600,
        amr: [{ method: 'password' }],
        jti: randomUUID(),
        ...overrides,
      }),
      refresh_token: refresh,
      expires_in: 3600,
      token_type: 'bearer',
    };
  };
  const userOf = async (id) => {
    const {
      rows: [user],
    } = await db.query(
      `SELECT id, email, phone, raw_app_meta_data app_metadata,
              raw_user_meta_data user_metadata, created_at FROM auth.users WHERE id = $1`,
      [id],
    );
    if (!user) return null;
    const { rows: factors } = await db.query(
      `SELECT id, friendly_name, factor_type::text, status::text, created_at, updated_at
       FROM auth.mfa_factors WHERE user_id = $1 ORDER BY created_at`,
      [id],
    );
    return {
      ...user,
      aud: 'authenticated',
      role: 'authenticated',
      email: user.email ?? undefined,
      phone: user.phone ?? undefined,
      ...(factors.length ? { factors } : {}),
    };
  };
  const authenticate = async (request) => {
    const token = request.headers.authorization?.slice(7) ?? '';
    const [head, body, mac] = token.split('.');
    if (
      !mac ||
      createHmac('sha256', KEY)
        .update(`${head}.${body}`)
        .digest('base64url') !== mac
    )
      return null;
    const claims = JSON.parse(Buffer.from(body, 'base64url'));
    if (claims.exp * 1000 < Date.now()) return null;
    const { rowCount } = await db.query(
      'SELECT 1 FROM auth.sessions WHERE id = $1',
      [claims.session_id],
    );
    return rowCount ? claims : null;
  };
  const hash = (password) =>
    createHmac('sha256', 'pw').update(password).digest('hex');

  async function createUser(input) {
    const {
      rows: [row],
    } = await db.query(
      `INSERT INTO auth.users (email, phone, encrypted_password, raw_user_meta_data)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        input.email ?? null,
        input.phone?.replace(/^\+/, '') || null,
        hash(input.password),
        input.user_metadata ?? {},
      ],
    );
    return row.id;
  }

  const handlers = {
    'GET /health': async () => [200, { name: 'GoTrue', version: 'fake' }],
    'POST /token': async ({ query, body }) => {
      if (query.get('grant_type') === 'refresh_token') {
        const saved = refreshTokens.get(body.refresh_token);
        const {
          rows: [session],
        } = saved
          ? await db.query(
              'SELECT aal::text FROM auth.sessions WHERE id = $1',
              [saved.sessionId],
            )
          : { rows: [] };
        if (!session) return [400, { error_code: 'refresh_token_not_found' }];
        refreshTokens.delete(body.refresh_token);
        return [
          200,
          {
            ...issue(saved.userId, saved.sessionId, session.aal),
            user: await userOf(saved.userId),
          },
        ];
      }
      const {
        rows: [user],
      } = await db.query(
        'SELECT id FROM auth.users WHERE email = $1 AND encrypted_password = $2',
        [String(body.email).toLowerCase(), hash(body.password)],
      );
      if (!user)
        return [
          400,
          {
            error_code: 'invalid_credentials',
            msg: 'Invalid login credentials',
          },
        ];
      const {
        rows: [session],
      } = await db.query(
        "INSERT INTO auth.sessions (user_id, aal) VALUES ($1, 'aal1') RETURNING id",
        [user.id],
      );
      return [
        200,
        { ...issue(user.id, session.id, 'aal1'), user: await userOf(user.id) },
      ];
    },
    'GET /user': async ({ claims }) =>
      claims
        ? [200, await userOf(claims.sub)]
        : [403, { error_code: 'bad_jwt' }],
    'POST /logout': async ({ claims }) => {
      if (claims)
        await db.query('DELETE FROM auth.sessions WHERE id = $1', [
          claims.session_id,
        ]);
      return [204];
    },
    'POST /factors': async ({ claims, body }) => {
      if (!claims) return [401, { error_code: 'no_authorization' }];
      const secret = [...randomBytes(32)]
        .map((byte) => BASE32[byte % 32])
        .join('');
      const {
        rows: [factor],
      } = await db.query(
        `INSERT INTO auth.mfa_factors (user_id, friendly_name, factor_type, status, secret)
         VALUES ($1, $2, 'totp', 'unverified', $3) RETURNING id`,
        [claims.sub, body.friendly_name, secret],
      );
      return [
        200,
        {
          id: factor.id,
          type: 'totp',
          totp: {
            qr_code:
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h4v4H0zM6 0h4v4H6zM0 6h4v4H0z"/></svg>',
            secret,
            uri: `otpauth://totp/SafeNet?secret=${secret}`,
          },
        },
      ];
    },
    'POST /factors/:id/challenge': async ({ claims, id }) => {
      if (!claims) return [401, {}];
      const challenge = randomUUID();
      challenges.set(challenge, id);
      return [200, { id: challenge, type: 'totp', expires_at: 0 }];
    },
    'POST /factors/:id/verify': async ({ claims, id, body }) => {
      const {
        rows: [factor],
      } = claims
        ? await db.query(
            'SELECT secret FROM auth.mfa_factors WHERE id = $1 AND user_id = $2',
            [id, claims.sub],
          )
        : { rows: [] };
      const known = challenges.get(body.challenge_id) === id;
      challenges.delete(body.challenge_id);
      const near = factor
        ? [0, -30_000, 30_000].map((ms) => totp(factor.secret, Date.now() + ms))
        : [];
      if (!known || !near.includes(body.code))
        return [422, { error_code: 'mfa_verification_failed' }];
      await db.query(
        "UPDATE auth.mfa_factors SET status = 'verified', updated_at = now() WHERE id = $1",
        [id],
      );
      await db.query(
        "UPDATE auth.sessions SET aal = 'aal2', factor_id = $2 WHERE id = $1",
        [claims.session_id, id],
      );
      return [
        200,
        {
          ...issue(claims.sub, claims.session_id, 'aal2'),
          user: await userOf(claims.sub),
        },
      ];
    },
    'DELETE /factors/:id': async ({ claims, id }) => {
      if (claims)
        await db.query(
          'DELETE FROM auth.mfa_factors WHERE id = $1 AND user_id = $2',
          [id, claims.sub],
        );
      return [200, { id }];
    },
    'POST /admin/users': async ({ body }) => {
      try {
        return [200, await userOf(await createUser(body))];
      } catch (error) {
        if (error.code !== '23505') throw error;
        return [
          422,
          { code: 'email_exists', error_code: 'email_exists', msg: 'exists' },
        ];
      }
    },
    'GET /admin/users/:id': async ({ id }) => [200, await userOf(id)],
    // Sessions stay: signing them out is the API's own job in the tests.
    'PUT /admin/users/:id': async ({ id, body }) => {
      if (body.password)
        await db.query(
          'UPDATE auth.users SET encrypted_password = $2 WHERE id = $1',
          [id, hash(body.password)],
        );
      return [200, await userOf(id)];
    },
    'DELETE /admin/users/:id': async ({ id }) => {
      await db.query('DELETE FROM auth.users WHERE id = $1', [id]);
      return [200, {}];
    },
    'GET /admin/users/:id/factors': async ({ id }) => [
      200,
      (await userOf(id))?.factors ?? [],
    ],
    'DELETE /admin/users/:id/factors/:id': async ({ last }) => {
      await db.query('DELETE FROM auth.mfa_factors WHERE id = $1', [last]);
      return [200, { id: last }];
    },
    'POST /recover': async () => [200, {}],
  };

  const server = createServer((request, response) => {
    void (async () => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const target = new URL(request.url, 'http://fake');
      const path = target.pathname.replace(/^\/auth\/v1/, '');
      const ids = path.match(/[0-9a-f-]{36}/g) ?? [];
      const [id] = ids;
      const route = path.replace(/[0-9a-f-]{36}/g, ':id');
      calls.push(`${request.method} ${route}`);
      const handler = handlers[`${request.method} ${route}`];
      const [status, body] = handler
        ? await handler({
            id,
            last: ids.at(-1),
            query: target.searchParams,
            body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : {},
            claims: await authenticate(request).catch(() => null),
          })
        : [404, { error_code: 'not_found' }];
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'X-Supabase-Api-Version': '2024-01-01',
      });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    })().catch((error) => {
      response.writeHead(500);
      response.end(String(error));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    calls,
    createUser,
    issue,
    /** The authenticator secret of a user, as their phone would hold it. */
    async secretOf(userId) {
      const {
        rows: [row],
      } = await db.query(
        'SELECT secret FROM auth.mfa_factors WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
        [userId],
      );
      return row?.secret;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.end();
    },
  };
}

module.exports = { startFakeGoTrue, totp };
