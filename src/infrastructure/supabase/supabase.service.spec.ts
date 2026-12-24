import { ConfigService } from '@nestjs/config';
import { createClient } from '@supabase/supabase-js';
import { SupabaseService } from './supabase.service';

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({})),
}));

describe('Supabase Auth request deadlines', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  function setup() {
    const service = new SupabaseService(
      new ConfigService({
        supabase: {
          url: 'https://supabase.example',
          anonKey: 'test-anon-key',
          serviceRoleKey: 'test-server-key',
          authTimeoutMs: 20,
        },
      }),
      {
        profile: {
          findMany: jest
            .fn()
            .mockImplementation(
              ({ where }: { where: { id: { in: string[] } } }) =>
                Promise.resolve(where.id.in.map((id) => ({ id }))),
            ),
        },
      } as never,
    );
    service.onModuleInit();
    jest.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new Error('Request aborted')),
            { once: true },
          );
        }),
    );
    return jest.mocked(createClient).mock.calls[0][2]!.global!.fetch!;
  }

  it('aborts a stalled Auth request at the configured deadline', async () => {
    const authFetch = setup();
    await expect(
      authFetch('https://supabase.example/auth/v1/admin/users'),
    ).rejects.toThrow('Request aborted');
  });

  it('changes a password with the token of the user, not the server key', async () => {
    setup();
    const service = new SupabaseService(
      new ConfigService({
        supabase: { url: 'https://supabase.example', anonKey: 'test-anon-key' },
      }),
      {} as never,
    );
    const input = { currentPassword: 'Old@12345', newPassword: 'New@12345' };
    const call = jest.mocked(globalThis.fetch);

    call.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await expect(service.updateOwnPassword('mine', input)).resolves.toBeNull();
    const [url, init] = call.mock.calls[0];
    expect(url).toBe('https://supabase.example/auth/v1/user');
    expect(init).toMatchObject({
      method: 'PUT',
      headers: { apikey: 'test-anon-key', Authorization: 'Bearer mine' },
    });

    call.mockResolvedValueOnce(
      new Response('{"code":"same_password"}', { status: 422 }),
    );
    await expect(service.updateOwnPassword('mine', input)).resolves.toBe(
      'same_password',
    );
    call.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await expect(service.updateOwnPassword('mine', input)).resolves.toBe(
      'http_502',
    );
    call.mockRejectedValueOnce(new Error('offline'));
    await expect(service.updateOwnPassword('mine', input)).resolves.toBe(
      'unreachable',
    );
  });

  it('also honors cancellation requested by the original caller', async () => {
    const authFetch = setup();
    const controller = new AbortController();
    const response = authFetch('https://supabase.example/auth/v1/resend', {
      signal: controller.signal,
    });
    controller.abort();
    await expect(response).rejects.toThrow('Request aborted');
  });
});

describe('Supabase access-token verification cache', () => {
  const user = { id: 'u1', email: 'a@b.c', role: 'authenticated' };
  const jwt = (exp: number) =>
    `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;

  function setup() {
    const getUser = jest
      .fn()
      .mockResolvedValue({ data: { user }, error: null });
    jest.mocked(createClient).mockReturnValue({ auth: { getUser } } as never);
    const service = new SupabaseService(
      new ConfigService({
        supabase: {
          url: 'https://supabase.example',
          anonKey: 'anon',
          serviceRoleKey: 'server',
        },
      }),
      {
        profile: {
          findMany: jest
            .fn()
            .mockImplementation(
              ({ where }: { where: { id: { in: string[] } } }) =>
                Promise.resolve(where.id.in.map((id) => ({ id }))),
            ),
        },
      } as never,
    );
    service.onModuleInit();
    return { service, getUser };
  }

  afterEach(() => {
    jest.useRealTimers();
    jest.mocked(createClient).mockReset();
  });

  it('verifies a token remotely once, then reuses it for up to 60s', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const { service, getUser } = setup();
    const token = jwt(1_000_000 / 1000 + 3600);
    await expect(service.verifyToken(token)).resolves.toMatchObject({
      id: 'u1',
    });
    await service.verifyToken(token);
    expect(getUser).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_001);
    await service.verifyToken(token);
    expect(getUser).toHaveBeenCalledTimes(2);
  });

  it('knows the session of a token and forgets it once revoked', async () => {
    const { service, getUser } = setup();
    const token = `h.${Buffer.from(
      JSON.stringify({ exp: Date.now() / 1000 + 3600, session_id: 's1' }),
    ).toString('base64url')}.s`;
    await expect(service.verifyToken(token)).resolves.toMatchObject({
      sessionId: 's1',
    });
    service.invalidateSessions(['s2']);
    await service.verifyToken(token);
    expect(getUser).toHaveBeenCalledTimes(1);
    service.invalidateSessions(['s1']);
    await service.verifyToken(token);
    expect(getUser).toHaveBeenCalledTimes(2);
  });

  it('never caches past the token exp claim', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const { service, getUser } = setup();
    const token = jwt(1_000_000 / 1000 + 5);
    await service.verifyToken(token);
    jest.advanceTimersByTime(5_001);
    await service.verifyToken(token);
    expect(getUser).toHaveBeenCalledTimes(2);
  });

  it('does not cache rejected tokens', async () => {
    const { service, getUser } = setup();
    getUser.mockResolvedValue({
      data: { user: null },
      error: Object.assign(new Error('bad'), { status: 401 }),
    });
    const token = jwt(Date.now() / 1000 + 3600);
    await expect(service.verifyToken(token)).resolves.toBeNull();
    await expect(service.verifyToken(token)).resolves.toBeNull();
    expect(getUser).toHaveBeenCalledTimes(2);
  });
});

describe('one device per account', () => {
  const HOLDER = '11111111-1111-4111-8111-111111111111';
  const OLD = '22222222-2222-4222-8222-222222222222';
  const replacedAt = new Date('2026-12-24T03:00:00Z');
  const token = (sessionId: string, method = 'password') =>
    `x.${Buffer.from(
      JSON.stringify({ session_id: sessionId, amr: [{ method }] }),
    ).toString('base64url')}.y`;

  function setup(latest: object | null, singleDeviceLogin = true) {
    const rows: Record<string, object> = {
      [OLD]: { endedAt: replacedAt, endReason: 'replaced', replacedBy: HOLDER },
      [HOLDER]: { deviceName: 'Pixel 9' },
    };
    const service = new SupabaseService(
      new ConfigService({ singleDeviceLogin }),
      {
        profile: { findMany: jest.fn().mockResolvedValue([{ id: 'u1' }]) },
        accountSession: {
          findFirst: jest.fn().mockResolvedValue(latest),
          findUnique: jest.fn(({ where }: { where: { sessionId: string } }) =>
            Promise.resolve(rows[where.sessionId] ?? null),
          ),
        },
      } as never,
    );
    jest.spyOn(service, 'getAuthClient').mockReturnValue({
      auth: {
        getUser: jest
          .fn()
          .mockResolvedValue({ data: { user: { id: 'u1' } }, error: null }),
      },
    } as never);
    return service;
  }
  const active = { sessionId: HOLDER, endedAt: null, endReason: null };

  it('accepts only the session that holds the account', async () => {
    const service = setup(active);
    await expect(service.verifyToken(token(HOLDER))).resolves.toMatchObject({
      id: 'u1',
    });
    await expect(service.verifyToken(token(OLD))).rejects.toMatchObject({
      code: 'SESSION_REPLACED',
      details: { deviceName: 'Pixel 9', replacedAt },
    });
  });

  it.each([
    ['nobody signed in through this rule yet', null, true],
    [
      'the rule was off at the last sign-in',
      { endReason: 'not_enforced' },
      true,
    ],
    ['the rule is off', active, false],
  ])('accepts every session while %s', async (_name, latest, enabled) => {
    const service = setup(latest, enabled);
    await expect(service.verifyToken(token(OLD))).resolves.toMatchObject({
      id: 'u1',
    });
  });

  it('lets a mailed link set a password and nothing else', async () => {
    const service = setup(active);
    await expect(
      service.verifyToken(token(OLD, 'recovery'), true),
    ).resolves.toMatchObject({ id: 'u1' });
    for (const [method, allowRecovery] of [
      ['recovery', false],
      ['password', true],
    ] as const) {
      await expect(
        service.verifyToken(token(OLD, method), allowRecovery),
      ).rejects.toMatchObject({ code: 'SESSION_REPLACED' });
    }
  });
});
