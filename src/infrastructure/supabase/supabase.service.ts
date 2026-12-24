import { createHash } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { PrismaService } from '../database/prisma.service';
import { LATEST_ACCOUNT_SESSION } from './latest-account-session';
import {
  ForbiddenError,
  ServiceUnavailableError,
  SessionReplacedError,
} from '../../common/errors/app.error';
import { ErrorCode } from '../../common/constants/error-codes';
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

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  invalidateToken(token: string) {
    this.tokenCache.delete(createHash('sha256').update(token).digest('hex'));
  }

  /** Stops accepting cached tokens of sessions that were just revoked. */
  invalidateSessions(sessionIds: string[]) {
    const revoked = new Set(sessionIds);
    for (const [key, { user }] of this.tokenCache) {
      if (user.sessionId && revoked.has(user.sessionId)) {
        this.tokenCache.delete(key);
      }
    }
  }

  async activeUserIds(ids: string[]) {
    return new Set(
      (
        await this.prisma.profile.findMany({
          where: { id: { in: ids }, accountStatus: 'active' },
          select: { id: true },
        })
      ).map((row) => row.id),
    );
  }

  /** On which device the session of a dead token was replaced, or null. */
  async replacementOf(token: string) {
    return this.findReplacement(tokenSessionId(token));
  }

  private get singleDevice() {
    return this.configService.get<boolean>('singleDeviceLogin') === true;
  }

  /** A session id is as secret as the token it came in, so it is proof enough. */
  private async findReplacement(sessionId: string | undefined) {
    if (!this.singleDevice || !sessionId || !UUID.test(sessionId)) return null;
    const ended = await this.prisma.accountSession.findUnique({
      where: { sessionId },
      select: { endedAt: true, endReason: true, replacedBy: true },
    });
    if (ended?.endReason !== 'replaced' || !ended.endedAt) return null;
    const next = ended.replacedBy
      ? await this.prisma.accountSession.findUnique({
          where: { sessionId: ended.replacedBy },
          select: { deviceName: true },
        })
      : null;
    return { deviceName: next?.deviceName ?? null, replacedAt: ended.endedAt };
  }

  /**
   * One device per account: once a sign-in went through this API, only its
   * session counts. That also refuses sessions opened at Supabase directly
   * with the app's public key, which skip the e-mailed code.
   */
  private async requireHolder(user: AuthUser) {
    if (!this.singleDevice) return;
    const latest = await this.prisma.accountSession.findFirst({
      where: { userId: user.id },
      orderBy: LATEST_ACCOUNT_SESSION,
      select: { sessionId: true, endedAt: true, endReason: true },
    });
    if (!latest || latest.endReason === 'not_enforced') return;
    if (latest.sessionId === user.sessionId && !latest.endedAt) return;
    throw new SessionReplacedError(await this.findReplacement(user.sessionId));
  }

  private async requireActive(user: AuthUser, recovery = false) {
    if (!(await this.activeUserIds([user.id])).has(user.id)) {
      throw new ForbiddenError(
        'Tài khoản không được phép truy cập',
        ErrorCode.ACCESS_DENIED,
      );
    }
    if (!recovery) await this.requireHolder(user);
    return user;
  }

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

  /** Changes the password with the user's own token; null when it was changed. */
  async updateOwnPassword(
    accessToken: string,
    {
      currentPassword,
      newPassword,
    }: Record<'currentPassword' | 'newPassword', string>,
  ): Promise<string | null> {
    const { error } = await this.updateOwnUser(accessToken, {
      password: newPassword,
      current_password: currentPassword,
    });
    return error;
  }

  /**
   * Updates the auth user with the user's own token; [error] is the provider's
   * code. A new email or phone only takes effect once its code is confirmed.
   * Called over HTTP because the client library needs the refresh token, which
   * the app never sends here.
   */
  async updateOwnUser(
    accessToken: string,
    changes: Record<string, string>,
  ): Promise<{
    error: string | null;
    user?: { email?: string; phone?: string };
  }> {
    const url = this.configService.get<string>('supabase.url') || '';
    const anonKey = this.configService.get<string>('supabase.anonKey') || '';
    try {
      const response = await fetch(`${url}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Supabase-Api-Version': '2024-01-01',
        },
        body: JSON.stringify(changes),
        signal: AbortSignal.timeout(
          this.configService.get<number>('supabase.authTimeoutMs') ?? 10000,
        ),
      });
      const body = (await response.json().catch(() => null)) as {
        code?: unknown;
        error_code?: unknown;
        email?: string;
        phone?: string;
      } | null;
      if (response.ok) {
        return {
          error: null,
          user: { email: body?.email, phone: body?.phone },
        };
      }
      const code = body?.error_code ?? body?.code;
      return {
        error: typeof code === 'string' ? code : `http_${response.status}`,
      };
    } catch {
      return { error: 'unreachable' };
    }
  }

  /** [allowRecovery] also takes a session opened by an e-mailed link or code. */
  async verifyToken(
    token: string,
    allowRecovery = false,
  ): Promise<AuthUser | null> {
    const recovery = allowRecovery && openedByCode(token);
    const key = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const cached = this.tokenCache.get(key);
    if (cached && cached.expiresAt > now)
      return this.requireActive(cached.user, recovery);
    this.tokenCache.delete(key);

    try {
      const { data, error } = await this.getAuthClient().auth.getUser(token);
      if (
        error &&
        (!error.status || error.status >= 500 || error.status === 429)
      )
        throw new ServiceUnavailableError();
      if (error || !data?.user) return null;

      const user = data.user;
      const authUser: AuthUser = {
        id: user.id,
        email: user.email,
        phone: user.phone,
        role: user.role,
        app_metadata: user.app_metadata,
        user_metadata: user.user_metadata,
        sessionId: tokenSessionId(token),
      };
      this.cacheToken(key, authUser, now, tokenExpiryMs(token));
      return this.requireActive(authUser, recovery);
    } catch {
      this.logger.warn('Supabase access-token verification failed');
      throw new ServiceUnavailableError();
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

interface TokenClaims {
  exp?: unknown;
  session_id?: unknown;
  amr?: unknown;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** How Supabase marks a session opened by a mailed (or texted) link or code. */
const CODE_METHODS = ['otp', 'recovery', 'magiclink'];

/** Claims of a JWT, not verified here; empty when unreadable. */
function tokenClaims(token: string): TokenClaims {
  try {
    return (JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) ?? {}) as TokenClaims;
  } catch {
    return {};
  }
}

/** `exp` claim in ms, or null when it can't be read (then: no cache). */
function tokenExpiryMs(token: string): number | null {
  const { exp } = tokenClaims(token);
  return typeof exp === 'number' ? exp * 1000 : null;
}

function openedByCode(token: string): boolean {
  const { amr } = tokenClaims(token);
  return (
    Array.isArray(amr) &&
    amr.some((entry: { method?: unknown } | null) =>
      CODE_METHODS.includes(String(entry?.method)),
    )
  );
}

export function tokenSessionId(token: string): string | undefined {
  const { session_id: id } = tokenClaims(token);
  return typeof id === 'string' ? id : undefined;
}
