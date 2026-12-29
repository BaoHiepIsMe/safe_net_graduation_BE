import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../../../common/constants/error-codes';
import { DataSealer } from '../../../common/crypto/data-sealer.service';
import {
  AppError,
  BusinessRuleError,
  ConflictError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../../../common/errors/app.error';
import { AdminDb } from '../core/admin-db.service';
import { permissionsOf } from '../core/admin-permissions';
import type { AdminActor } from '../core/admin-route.decorator';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  MFA_MAX_FAILURES,
  MFA_STAGE_MS,
  SESSION_TOUCH_MS,
} from './admin-auth.constants';
import {
  AdminIdentityService,
  type StaffTokens,
} from './admin-identity.service';
import {
  AdminSessionsRepository,
  type SessionRow,
} from './admin-sessions.repository';

const HOUR_MS = 60 * 60_000;

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly identity: AdminIdentityService,
    private readonly sessions: AdminSessionsRepository,
    private readonly sealer: DataSealer,
    private readonly db: AdminDb,
    private readonly config: ConfigService,
  ) {}

  /**
   * First step. A wrong password, an app user and a disabled staff member all
   * get the same answer, so the form tells nobody who works here.
   */
  async signIn(
    email: string,
    password: string,
    correlationId: string | null,
    now = new Date(),
  ) {
    const key = this.sealer.mac('admin-login', email);
    if (await this.sessions.isThrottled(key, now, LOGIN_MAX_FAILURES)) {
      await this.audit('auth.sign_in_throttled', 'denied', correlationId);
      throw new AppError(
        ErrorCode.RATE_LIMIT_EXCEEDED,
        'Đã thử quá nhiều lần. Hãy đợi 15 phút rồi thử lại',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const tokens = await this.identity.signIn(email, password);
    const identity =
      tokens && (await this.identity.identify(tokens.accessToken));
    const staff =
      identity && (await this.sessions.activeStaff(identity.subject));
    if (!tokens || !identity || !staff) {
      if (tokens) await this.identity.signOut(tokens.accessToken);
      await this.sessions.countLoginFailure(key, now, LOGIN_WINDOW_MS);
      await this.audit('auth.sign_in', 'denied', correlationId);
      throw new UnauthorizedError(
        'Email hoặc mật khẩu không đúng',
        ErrorCode.INVALID_CREDENTIALS,
      );
    }
    await this.audit('auth.password_accepted', 'ok', correlationId, staff);
    await this.sessions.clearLoginFailures(key);
    const opened = this.newToken();
    await this.sessions.create({
      id: opened.id,
      tokenHash: opened.hash,
      staffId: staff.id,
      stage: 'mfa',
      authSessionId: identity.sessionId,
      sealedTokens: this.sealTokens(identity.sessionId, tokens),
      expiresAt: new Date(now.getTime() + MFA_STAGE_MS),
    });
    return {
      token: opened.token,
      step: identity.factors.some((factor) => factor.verified)
        ? ('verify' as const)
        : ('enroll' as const),
    };
  }

  /** The QR code for a first authenticator app. Never replaces a verified one. */
  async enroll(session: SessionRow) {
    const { accessToken } = this.openTokens(session);
    const identity = await this.identity.identify(accessToken);
    if (!identity) this.expired();
    if (identity.factors.some((factor) => factor.verified)) {
      throw new ConflictError(
        'Tài khoản đã có ứng dụng xác thực',
        ErrorCode.STATE_CONFLICT,
      );
    }
    for (const factor of identity.factors) {
      await this.identity.removeFactor(accessToken, factor.id);
    }
    return this.identity.enrollTotp(accessToken, session.code);
  }

  /**
   * Second step, and the later re-check before a risky action. Either way the
   * browser gets a new session token and the old one stops working.
   */
  async verify(
    session: SessionRow,
    code: string,
    correlationId: string | null,
    now = new Date(),
  ) {
    const action =
      session.stage === 'mfa' ? 'auth.signed_in' : 'auth.stepped_up';
    const tokens = await this.freshTokens(session);
    const before = await this.identity.identify(tokens.accessToken);
    if (!before) this.expired();
    const factor =
      before.factors.find((item) => item.verified) ??
      (session.stage === 'mfa' ? before.factors.at(-1) : undefined);
    const raised =
      factor &&
      (await this.identity.verifyTotp(tokens.accessToken, factor.id, code));
    const after = raised && (await this.identity.identify(raised.accessToken));
    if (!raised || !after?.strong || after.subject !== session.authSubject) {
      const failures = await this.sessions.countMfaFailure(session.id);
      await this.audit(
        `${action}_code`,
        'denied',
        correlationId,
        staffOf(session),
      );
      if (failures >= MFA_MAX_FAILURES) {
        await this.sessions.end(session.id, 'mfa_failed');
        await this.identity.signOut(tokens.accessToken);
        this.expired();
      }
      throw new BusinessRuleError(
        ErrorCode.ADMIN_MFA_INVALID,
        'Mã xác thực không đúng hoặc đã hết hạn',
      );
    }
    await this.audit(action, 'ok', correlationId, staffOf(session));
    const opened = this.newToken();
    const replaced = await this.sessions.replace(session.id, {
      id: opened.id,
      tokenHash: opened.hash,
      staffId: session.staffId,
      stage: 'active',
      authSessionId: after.sessionId,
      sealedTokens: this.sealTokens(after.sessionId, raised),
      // Re-checking never extends the longest a sign-in may last.
      expiresAt:
        session.stage === 'mfa'
          ? new Date(now.getTime() + this.maxHours * HOUR_MS)
          : session.expiresAt,
      stepUpAt: now,
    });
    if (!replaced) this.expired();
    return { token: opened.token };
  }

  async signOut(session: SessionRow, correlationId: string | null) {
    await this.sessions.end(session.id, 'signed_out');
    await this.audit('auth.signed_out', 'ok', correlationId, staffOf(session));
    await this.identity.signOut(this.openTokens(session).accessToken);
  }

  /** Sets the password of an invited staff member and activates them. */
  async acceptInvite(
    token: string,
    password: string,
    correlationId: string | null,
    now = new Date(),
  ) {
    const invite = await this.sessions.openInvite(sha256(token), now);
    if (!invite) this.inviteInvalid();
    const subject = await this.identity.createIdentity(
      invite.staff.email,
      password,
    );
    if (!subject) {
      throw new ConflictError(
        'Email này đã có tài khoản SafeNet. Hãy dùng một email riêng cho công việc quản trị',
        ErrorCode.USER_ALREADY_EXISTS,
      );
    }
    let linked = false;
    try {
      linked = await this.sessions.activate(
        invite.id,
        invite.staff.id,
        subject,
        now,
      );
    } finally {
      if (!linked) await this.identity.removeIdentity(subject);
    }
    if (!linked) this.inviteInvalid();
    await this.audit('staff.activated', 'ok', correlationId, invite.staff);
  }

  /**
   * The session behind a cookie, checked against the database every time:
   * a disabled staff member, a changed role, a lost second factor or an ended
   * Supabase session counts from the next request on.
   */
  async resolve(
    token: string,
    background: boolean,
    now = new Date(),
  ): Promise<SessionRow | null> {
    const session = await this.sessions.find(sha256(token));
    if (!session) return null;
    const idleSince = now.getTime() - session.lastSeenAt.getTime();
    const idle = session.stage === 'active' && idleSince > this.idleMs;
    if (session.expiresAt <= now || idle) {
      await this.sessions.end(session.id, 'expired');
      return null;
    }
    if (session.stage === 'active' && !session.strong) {
      await this.sessions.end(session.id, 'expired');
      return null;
    }
    if (!background && idleSince > SESSION_TOUCH_MS) {
      await this.sessions.touch(session.id, now);
    }
    return session;
  }

  isSteppedUp(session: SessionRow, now = new Date()) {
    const minutes = this.config.get<number>('admin.stepUpMinutes') ?? 5;
    return (
      session.stepUpAt !== null &&
      now.getTime() - session.stepUpAt.getTime() <= minutes * 60_000
    );
  }

  /** Bound to the session, so it changes whenever the session does. */
  csrfToken(session: Pick<SessionRow, 'tokenHash'>) {
    return this.sealer.mac('admin-csrf', session.tokenHash);
  }

  csrfTokenOf(token: string) {
    return this.csrfToken({ tokenHash: sha256(token) });
  }

  describe(session: SessionRow) {
    return {
      stage: session.stage,
      csrfToken: this.csrfToken(session),
      staff: {
        code: session.code,
        displayName: session.displayName,
        role: session.role,
      },
      permissions:
        session.stage === 'active' ? permissionsOf(session.role) : [],
      idleSeconds: this.idleMs / 1000,
      expiresAt: session.expiresAt,
    };
  }

  actor(session: SessionRow, correlationId: string | null): AdminActor {
    return {
      staffId: session.staffId,
      code: session.code,
      displayName: session.displayName,
      role: session.role,
      sessionId: session.id,
      correlationId,
    };
  }

  private get idleMs() {
    return (this.config.get<number>('admin.sessionIdleMinutes') ?? 15) * 60_000;
  }

  private get maxHours() {
    return this.config.get<number>('admin.sessionMaxHours') ?? 8;
  }

  private newToken() {
    const token = randomBytes(32).toString('base64url');
    return { id: randomUUID(), token, hash: sha256(token) };
  }

  private sealTokens(authSessionId: string, tokens: StaffTokens) {
    return this.sealer.seal(
      'admin-session',
      authSessionId,
      JSON.stringify(tokens),
    );
  }

  private openTokens(session: SessionRow): StaffTokens {
    const opened = this.sealer.open(
      'admin-session',
      session.authSessionId,
      session.sealedTokens,
    );
    if (!opened) this.expired();
    return JSON.parse(opened) as StaffTokens;
  }

  /** Access tokens last about an hour, a portal session longer. */
  private async freshTokens(session: SessionRow): Promise<StaffTokens> {
    const stored = this.openTokens(session);
    if (session.stage === 'mfa') return stored;
    if (await this.identity.identify(stored.accessToken)) return stored;
    const renewed = await this.identity.refresh(stored.refreshToken);
    if (!renewed) this.expired();
    await this.sessions.saveTokens(
      session.id,
      this.sealTokens(session.authSessionId, renewed),
    );
    return renewed;
  }

  /** Signing in stops when it cannot be recorded. */
  private async audit(
    action: string,
    result: 'ok' | 'denied',
    correlationId: string | null,
    staff?: { id: string; code: string; role: string },
  ) {
    try {
      await this.db.recordSystem({ action, staff }, result, correlationId);
    } catch {
      throw new ServiceUnavailableError();
    }
  }

  private expired(): never {
    throw new UnauthorizedError(
      'Phiên quản trị đã kết thúc. Hãy đăng nhập lại',
      ErrorCode.ADMIN_SESSION_EXPIRED,
    );
  }

  private inviteInvalid(): never {
    throw new BusinessRuleError(
      ErrorCode.ADMIN_INVITE_INVALID,
      'Liên kết kích hoạt không đúng, đã dùng hoặc đã hết hạn',
    );
  }
}

function staffOf(session: SessionRow) {
  return { id: session.staffId, code: session.code, role: session.role };
}

export function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
