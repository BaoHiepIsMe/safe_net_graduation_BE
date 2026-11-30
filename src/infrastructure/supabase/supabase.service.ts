import { createHash } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { AuthUser } from '../../common/decorators/current-user.decorator';

/**
 * Supabase Auth is remote (~200ms per call) and every HTTP request verifies
 * its token, so a verified token is reused for a short time. Trade-off: a
 * revoked token keeps working for at most this long (never past its `exp`).
 */
const TOKEN_CACHE_TTL_MS = 60_000;
const TOKEN_CACHE_MAX = 1_000;

@Injectable()
export class SupabaseService implements OnModuleInit {
  private readonly logger = new Logger(SupabaseService.name);
  private adminClient: SupabaseClient | null = null;
  private authClient: SupabaseClient | null = null;
  private readonly tokenCache = new Map<
    string,
    { user: AuthUser; expiresAt: number }
  >();

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    const supabaseUrl = this.configService.get<string>('supabase.url') || '';
    const anonKey = this.configService.get<string>('supabase.anonKey') || '';
    const serviceRoleKey =
      this.configService.get<string>('supabase.serviceRoleKey') || '';

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      this.logger.warn(
        'Supabase is disabled because required development configuration is incomplete.',
      );
      return;
    }

    const clientOptions = {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          const timeoutMs =
            this.configService.get<number>('supabase.authTimeoutMs') ?? 10000;
          const deadline = AbortSignal.timeout(timeoutMs);
          return fetch(input, {
            ...init,
            signal: init?.signal
              ? AbortSignal.any([init.signal, deadline])
              : deadline,
          });
        },
      },
    };
    this.authClient = createClient(supabaseUrl, anonKey, clientOptions);
    this.adminClient = createClient(supabaseUrl, serviceRoleKey, clientOptions);
  }

  getAdminAuthClient(): SupabaseClient {
    if (!this.adminClient) {
      throw new Error('Supabase admin client is not configured');
    }
    return this.adminClient;
  }

  getAuthClient(): SupabaseClient {
    if (!this.authClient) {
      throw new Error('Supabase auth client is not configured');
    }
    return this.authClient;
  }

  async verifyToken(token: string): Promise<AuthUser | null> {
    const key = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const cached = this.tokenCache.get(key);
    if (cached && cached.expiresAt > now) return cached.user;
    this.tokenCache.delete(key);

    try {
      const { data, error } = await this.getAuthClient().auth.getUser(token);
      if (error || !data?.user) return null;

      const user = data.user;
      const authUser: AuthUser = {
        id: user.id,
        email: user.email,
        phone: user.phone,
        role: user.role,
        app_metadata: user.app_metadata,
        user_metadata: user.user_metadata,
      };
      this.cacheToken(key, authUser, now, tokenExpiryMs(token));
      return authUser;
    } catch {
      this.logger.warn('Supabase access-token verification failed');
      return null;
    }
  }

  private cacheToken(
    key: string,
    user: AuthUser,
    now: number,
    tokenExpiresAt: number | null,
  ) {
    const expiresAt = Math.min(now + TOKEN_CACHE_TTL_MS, tokenExpiresAt ?? 0);
    if (expiresAt <= now) return;
    if (this.tokenCache.size >= TOKEN_CACHE_MAX) {
      for (const [k, v] of this.tokenCache) {
        if (v.expiresAt <= now) this.tokenCache.delete(k);
      }
      if (this.tokenCache.size >= TOKEN_CACHE_MAX) this.tokenCache.clear();
    }
    this.tokenCache.set(key, { user, expiresAt });
  }
}

/** `exp` claim of a JWT in ms, or null when it can't be read (then: no cache). */
function tokenExpiryMs(token: string): number | null {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}
