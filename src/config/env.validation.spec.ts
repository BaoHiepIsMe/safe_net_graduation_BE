import { validateEnv } from './env.validation';

describe('environment validation', () => {
  it('bounds the database pool and has a small per-process default', () => {
    expect(validateEnv({}).DATABASE_POOL_MAX).toBe(5);
    expect(validateEnv({ DATABASE_POOL_MAX: '3' }).DATABASE_POOL_MAX).toBe(3);
    expect(validateEnv({}).DATABASE_TRANSACTION_MAX_WAIT_MS).toBe(10000);
    expect(() =>
      validateEnv({ DATABASE_TRANSACTION_MAX_WAIT_MS: '0' }),
    ).toThrow();
    for (const value of ['0', '-1', '1.5', 'invalid']) {
      expect(() => validateEnv({ DATABASE_POOL_MAX: value })).toThrow();
    }
  });
  it('fails fast when production Supabase configuration is missing', () => {
    expect(() =>
      validateEnv({ NODE_ENV: 'production', CORS_ORIGINS: 'https://app.test' }),
    ).toThrow('SUPABASE_URL');
  });

  it('rejects wildcard production CORS', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        CORS_ORIGINS: '*',
        SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
        SUPABASE_SERVICE_ROLE_KEY: 'service-key',
        DATABASE_URL: 'postgresql://user:password@db.example.test:5432/app',
      }),
    ).toThrow('CORS_ORIGINS');
  });

  it('accepts an explicit production allowlist and required credentials', () => {
    expect(
      validateEnv({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.safenet.test',
        SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
        SUPABASE_SERVICE_ROLE_KEY: 'service-key',
        DATABASE_URL: 'postgresql://user:password@db.example.test:5432/app',
      }).NODE_ENV,
    ).toBe('production');
  });

  it('allows TURN variables to be omitted or empty', () => {
    const parsed = validateEnv({
      TURN_URLS: '',
      TURN_USERNAME: '',
      TURN_CREDENTIAL: '',
    });
    expect(parsed.TURN_URLS).toBeUndefined();
    expect(parsed.TURN_USERNAME).toBeUndefined();
    expect(parsed.TURN_CREDENTIAL).toBeUndefined();
  });
});
