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
      error: new Error('bad'),
    });
    const token = jwt(Date.now() / 1000 + 3600);
    await expect(service.verifyToken(token)).resolves.toBeNull();
    await expect(service.verifyToken(token)).resolves.toBeNull();
    expect(getUser).toHaveBeenCalledTimes(2);
  });
});
