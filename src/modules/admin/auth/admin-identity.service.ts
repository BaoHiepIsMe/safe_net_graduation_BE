import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { ServiceUnavailableError } from '../../../common/errors/app.error';
import { SupabaseService } from '../../../infrastructure/supabase/supabase.service';

export interface StaffTokens {
  accessToken: string;
  refreshToken: string;
}

export interface StaffIdentity {
  subject: string;
  sessionId: string;
  strong: boolean;
}

export interface TotpFactor {
  id: string;
  verified: boolean;
}

const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
});
const userSchema = z.object({
  id: z.uuid(),
  factors: z
    .array(
      z.object({ id: z.uuid(), factor_type: z.string(), status: z.string() }),
    )
    .nullish(),
});
const enrolledSchema = z.object({
  id: z.uuid(),
  totp: z.object({ uri: z.string(), secret: z.string() }),
});
const claimsSchema = z.object({
  sub: z.uuid(),
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  session_id: z.uuid(),
  aal: z.string(),
});

/**
 * Staff identities at Supabase Auth, called over HTTP: the client library
 * keeps one signed-in user per client, and here each request is another
 * staff member. Provider messages never leave this class.
 */
@Injectable()
export class AdminIdentityService {
  private readonly logger = new Logger(AdminIdentityService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly supabase: SupabaseService,
  ) {}

  /** Null when the address or password is wrong. */
  async signIn(email: string, password: string): Promise<StaffTokens | null> {
    return this.tokens(
      await this.call('POST', '/token?grant_type=password', null, {
        email,
        password,
      }),
    );
  }

  /** Null when the session has ended. */
  async refresh(refreshToken: string): Promise<StaffTokens | null> {
    return this.tokens(
      await this.call('POST', '/token?grant_type=refresh_token', null, {
        refresh_token: refreshToken,
      }),
    );
  }

  /**
   * Who [accessToken] belongs to. The provider checks the signature; the
   * claims are then checked here, since a valid token of another audience or
   * issuer must not open the portal.
   */
  async identify(
    accessToken: string,
  ): Promise<(StaffIdentity & { factors: TotpFactor[] }) | null> {
    const response = await this.call('GET', '/user', accessToken);
    if (!response.ok) return null;
    const user = userSchema.safeParse(response.body);
    const claims = claimsSchema.safeParse(readClaims(accessToken));
    if (!user.success || !claims.success) return null;
    const { sub, iss, aud, exp, session_id: sessionId, aal } = claims.data;
    if (
      sub !== user.data.id ||
      iss !== `${this.url}/auth/v1` ||
      ![aud].flat().includes('authenticated') ||
      exp * 1000 <= Date.now()
    ) {
      return null;
    }
    return {
      subject: sub,
      sessionId,
      strong: aal === 'aal2',
      factors: (user.data.factors ?? [])
        .filter((factor) => factor.factor_type === 'totp')
        .map(({ id, status }) => ({ id, verified: status === 'verified' })),
    };
  }

  async enrollTotp(accessToken: string, name: string) {
    const response = await this.call('POST', '/factors', accessToken, {
      factor_type: 'totp',
      friendly_name: name,
      issuer: 'SafeNet Admin',
    });
    const enrolled = enrolledSchema.safeParse(response.body);
    if (!response.ok || !enrolled.success) throw new ServiceUnavailableError();
    // The page draws the QR code from the address itself.
    return { uri: enrolled.data.totp.uri, secret: enrolled.data.totp.secret };
  }

  async removeFactor(accessToken: string, factorId: string) {
    await this.call('DELETE', `/factors/${factorId}`, accessToken);
  }

  /** New tokens at the higher level; null when [code] is wrong. */
  async verifyTotp(
    accessToken: string,
    factorId: string,
    code: string,
  ): Promise<StaffTokens | null> {
    const challenge = await this.call(
      'POST',
      `/factors/${factorId}/challenge`,
      accessToken,
      {},
    );
    const opened = z.object({ id: z.string() }).safeParse(challenge.body);
    if (!challenge.ok || !opened.success) return null;
    return this.tokens(
      await this.call('POST', `/factors/${factorId}/verify`, accessToken, {
        challenge_id: opened.data.id,
        code,
      }),
    );
  }

  /** Ends this session only; a failure is logged, the portal's own row rules. */
  async signOut(accessToken: string) {
    try {
      await this.call('POST', '/logout?scope=local', accessToken);
    } catch {
      this.logger.warn('A staff session was not ended at the auth provider');
    }
  }

  /** Null when the address already belongs to someone, app users included. */
  async createIdentity(email: string, password: string) {
    const { data, error } = await this.supabase
      .getAdminAuthClient()
      .auth.admin.createUser({ email, password, email_confirm: true });
    if (error?.code === 'email_exists') return null;
    if (error || !data.user) throw new ServiceUnavailableError();
    return data.user.id;
  }

  async removeIdentity(subject: string) {
    const { error } = await this.supabase
      .getAdminAuthClient()
      .auth.admin.deleteUser(subject);
    if (error) this.logger.error('An unfinished staff identity was left over');
  }

  private get url() {
    return this.config.get<string>('supabase.url') ?? '';
  }

  private tokens(response: { ok: boolean; body: unknown }): StaffTokens | null {
    const parsed = tokensSchema.safeParse(response.body);
    if (!response.ok || !parsed.success) return null;
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token,
    };
  }

  /** Throws when the provider is down or busy; a refusal is `ok: false`. */
  private async call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    accessToken: string | null,
    body?: object,
  ): Promise<{ ok: boolean; body: unknown }> {
    const anonKey = this.config.get<string>('supabase.anonKey') ?? '';
    if (!this.url || !anonKey) throw new ServiceUnavailableError();
    let response: Response;
    try {
      response = await fetch(`${this.url}/auth/v1${path}`, {
        method,
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${accessToken ?? anonKey}`,
          'Content-Type': 'application/json',
          'X-Supabase-Api-Version': '2024-01-01',
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(
          this.config.get<number>('supabase.authTimeoutMs') ?? 10_000,
        ),
      });
    } catch {
      throw new ServiceUnavailableError();
    }
    if (response.status >= 500 || response.status === 429) {
      throw new ServiceUnavailableError();
    }
    return {
      ok: response.ok,
      body: await response.json().catch((): unknown => null),
    };
  }
}

function readClaims(token: string): unknown {
  try {
    return JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    );
  } catch {
    return null;
  }
}
