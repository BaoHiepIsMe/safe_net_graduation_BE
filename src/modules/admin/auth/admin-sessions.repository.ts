import { Injectable } from '@nestjs/common';
import { STAFF_STATUS } from '../../../common/constants/account-status';
import { AdminDb } from '../core/admin-db.service';
import type { AdminRole } from '../core/admin-permissions';

export type SessionEnd =
  'signed_out' | 'rotated' | 'expired' | 'mfa_failed' | 'staff_changed';

export interface SessionRow {
  id: string;
  tokenHash: string;
  stage: 'mfa' | 'active';
  staffId: string;
  code: string;
  displayName: string;
  role: AdminRole;
  authSubject: string;
  authSessionId: string;
  sealedTokens: string;
  mfaFailures: number;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  stepUpAt: Date | null;
  /** The Supabase session still stands and passed a second factor. */
  strong: boolean;
}

export interface NewSession {
  id: string;
  tokenHash: string;
  staffId: string;
  stage: 'mfa' | 'active';
  authSessionId: string;
  sealedTokens: string;
  expiresAt: Date;
  stepUpAt?: Date | null;
}

/** Sign-in data: read outside the portal's restricted role on purpose. */
@Injectable()
export class AdminSessionsRepository {
  constructor(private readonly db: AdminDb) {}

  activeStaff(authSubject: string) {
    return this.db.system.adminStaff.findFirst({
      where: { authSubject, status: 'active' },
      select: { id: true, code: true, displayName: true, role: true },
    });
  }

  /** The open session with its staff member as they are now. */
  async find(tokenHash: string): Promise<SessionRow | null> {
    const [row] = await this.db.system.$queryRaw<SessionRow[]>`
      SELECT s.id, s.token_hash AS "tokenHash", s.stage,
             s.staff_id AS "staffId", m.code,
             m.display_name AS "displayName", m.role,
             m.auth_subject AS "authSubject",
             s.auth_session_id AS "authSessionId",
             s.sealed_tokens AS "sealedTokens",
             s.mfa_failures::int AS "mfaFailures",
             s.created_at AS "createdAt", s.last_seen_at AS "lastSeenAt",
             s.expires_at AS "expiresAt", s.step_up_at AS "stepUpAt",
             admin.auth_session_is_strong(s.auth_session_id, m.auth_subject)
               AS "strong"
      FROM admin.sessions s JOIN admin.staff m ON m.id = s.staff_id
      WHERE s.token_hash = ${tokenHash} AND s.ended_at IS NULL
        AND m.status = 'active'`;
    return row ?? null;
  }

  async create(session: NewSession) {
    await this.db.system.adminSession.create({
      data: session,
      select: { id: true },
    });
  }

  /** Swaps a session for a new one; false when the old one had just ended. */
  replace(oldId: string, session: NewSession) {
    return this.db.system.$transaction(async (tx) => {
      const { count } = await tx.adminSession.updateMany({
        where: { id: oldId, endedAt: null },
        data: { endedAt: new Date(), endReason: 'rotated' },
      });
      if (!count) return false;
      await tx.adminSession.create({ data: session, select: { id: true } });
      return true;
    });
  }

  async end(id: string, reason: SessionEnd) {
    await this.db.system.adminSession.updateMany({
      where: { id, endedAt: null },
      data: { endedAt: new Date(), endReason: reason },
    });
  }

  async touch(id: string, now: Date) {
    await this.db.system.adminSession.updateMany({
      where: { id, endedAt: null },
      data: { lastSeenAt: now },
    });
  }

  async saveTokens(id: string, sealedTokens: string) {
    await this.db.system.adminSession.updateMany({
      where: { id, endedAt: null },
      data: { sealedTokens },
    });
  }

  async countMfaFailure(id: string) {
    const row = await this.db.system.adminSession.update({
      where: { id },
      data: { mfaFailures: { increment: 1 } },
      select: { mfaFailures: true },
    });
    return row.mfaFailures;
  }

  async isThrottled(keyHash: string, now: Date, limit: number) {
    return (
      (await this.db.system.adminLoginThrottle.count({
        where: { keyHash, windowEndsAt: { gt: now }, failures: { gte: limit } },
      })) > 0
    );
  }

  async countLoginFailure(keyHash: string, now: Date, windowMs: number) {
    const windowEndsAt = new Date(now.getTime() + windowMs);
    await this.db.system.$executeRaw`
      INSERT INTO admin.login_throttles AS t (key_hash, failures, window_ends_at)
      VALUES (${keyHash}, 1, ${windowEndsAt})
      ON CONFLICT (key_hash) DO UPDATE SET
        failures = CASE WHEN t.window_ends_at > ${now}
                        THEN LEAST(t.failures + 1, 1000) ELSE 1 END,
        window_ends_at = CASE WHEN t.window_ends_at > ${now}
                              THEN t.window_ends_at ELSE ${windowEndsAt} END`;
  }

  async clearLoginFailures(keyHash: string) {
    await this.db.system.adminLoginThrottle.deleteMany({ where: { keyHash } });
  }

  openInvite(tokenHash: string, now: Date) {
    return this.db.system.adminInvite.findFirst({
      where: {
        tokenHash,
        usedAt: null,
        expiresAt: { gt: now },
        staff: { status: 'invited' },
      },
      select: {
        id: true,
        staff: { select: { id: true, code: true, email: true, role: true } },
      },
    });
  }

  /**
   * Links the new identity to its staff row and takes its app profile, made
   * by the signup trigger, out of use. False when the invite was just used.
   */
  activate(inviteId: string, staffId: string, subject: string, now: Date) {
    return this.db.system.$transaction(async (tx) => {
      const { count } = await tx.adminInvite.updateMany({
        where: { id: inviteId, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (!count) return false;
      const staff = await tx.adminStaff.updateMany({
        where: { id: staffId, status: 'invited' },
        data: { status: 'active', authSubject: subject, activatedAt: now },
      });
      const profile = await tx.profile.updateMany({
        where: { id: subject },
        data: {
          accountStatus: STAFF_STATUS,
          email: null,
          phoneNumber: null,
          fullName: null,
        },
      });
      if (staff.count !== 1 || profile.count !== 1) {
        throw new Error('The staff identity could not be linked');
      }
      return true;
    });
  }
}
