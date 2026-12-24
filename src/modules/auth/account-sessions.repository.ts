import {
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { serializableWrite } from '../../infrastructure/database/serializable-write';
import { LATEST_ACCOUNT_SESSION } from '../../infrastructure/supabase/latest-account-session';
import { findGuardianUserIds } from '../families/care-scope.util';
import type { LoginDeviceDto } from './dto/auth.dto';
import {
  DAY_MS,
  LOGIN_CODE_DAILY_LIMIT,
  LOGIN_CODE_MAX_ATTEMPTS,
  LOGIN_CODE_RESEND_MS,
  LOGIN_CODE_TTL_MS,
  SOS_BLOCK_WITHOUT_MANAGER_MS,
} from './login.constants';

type Tx = Prisma.TransactionClient;

export interface OpenSessionInput {
  userId: string;
  sessionId: string;
  device?: LoginDeviceDto;
  /** The e-mailed code; only with a [device]. */
  answer?: { challengeId: string; code: string };
}

export type OpenSessionResult =
  | {
      outcome: 'opened';
      /** The account left another device, which may have signed out before. */
      deviceChanged: boolean;
      /** Set when that device was still signed in and is signed out by this. */
      replaced: { deviceName: string | null } | null;
    }
  | { outcome: 'code_required' | 'sos_active' | 'code_expired' }
  | { outcome: 'code_wrong'; attemptsLeft: number };

export type ChallengeResult =
  | { outcome: 'created'; id: string; code: string }
  | { outcome: 'waiting'; id: string; createdAt: Date; expiresAt: Date }
  | { outcome: 'limit' };

/**
 * Which device holds an account while [singleDeviceLogin] is on.
 *
 * This is our own record, not `auth.sessions`: the app carries Supabase's
 * public key, so whoever knows the password can open and end Auth sessions
 * without this API. Only this API moves an account to another device.
 */
@Injectable()
export class AccountSessionsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Makes [sessionId] the account's session, or says what is missing. */
  open(input: OpenSessionInput, now = new Date()): Promise<OpenSessionResult> {
    return serializableWrite(
      this.prisma,
      async (tx) => {
        const holder = await this.holder(tx, input, now);
        if (holder.state === 'other') {
          if (await this.blockedBySos(tx, input.userId, now)) {
            return { outcome: 'sos_active' };
          }
          if (!input.answer) return { outcome: 'code_required' };
          const refused = await this.checkCode(tx, input, now);
          if (refused) return refused;
        }
        await tx.accountSession.updateMany({
          where: { userId: input.userId, endedAt: null },
          data: {
            endedAt: now,
            endReason: 'replaced',
            replacedBy: input.sessionId,
          },
        });
        await tx.accountSession.create({
          data: {
            sessionId: input.sessionId,
            userId: input.userId,
            installationId: input.device?.installationId,
            deviceName: input.device?.name,
            platform: input.device?.platform,
            startedAt: now,
          },
        });
        return {
          outcome: 'opened',
          deviceChanged: holder.deviceChanged,
          replaced:
            holder.state === 'other' ? { deviceName: holder.deviceName } : null,
        };
      },
      true,
    );
  }

  /**
   * Signs in while the rule is off. Accounts it once applied to are marked, so
   * turning it back on keeps every device signed in until the next sign-in.
   */
  async openUnenforced(userId: string, now = new Date()): Promise<void> {
    const latest = await this.latest(this.prisma, userId);
    if (!latest || latest.endReason === 'not_enforced') return;
    await this.prisma.accountSession.update({
      where: { sessionId: latest.sessionId },
      data: { endedAt: latest.endedAt ?? now, endReason: 'not_enforced' },
    });
  }

  /** The user signed out here: the next device needs only the password. */
  async close(userId: string, sessionId?: string, now = new Date()) {
    await this.prisma.accountSession.updateMany({
      where: { userId, sessionId, endedAt: null },
      data: { endedAt: now, endReason: 'signed_out' },
    });
  }

  /** Whether an SOS keeps [userId] from being signed out of their device. */
  async sosInProgress(userId: string, now = new Date()): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const latest = await this.latest(tx, userId);
      const signedOut = latest?.endedAt && latest.endReason !== 'not_enforced';
      return !signedOut && (await this.blockedBySos(tx, userId, now));
    });
  }

  /** A new code for this device, unless the last one was just sent. */
  createChallenge(
    userId: string,
    installationId: string,
    now = new Date(),
  ): Promise<ChallengeResult> {
    return serializableWrite(this.prisma, async (tx) => {
      const recent = await tx.loginChallenge.findMany({
        where: { userId, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
        orderBy: { createdAt: 'desc' },
      });
      const last = recent.find((row) => row.installationId === installationId);
      if (
        last &&
        now.getTime() - last.createdAt.getTime() < LOGIN_CODE_RESEND_MS
      ) {
        return {
          outcome: 'waiting',
          id: last.id,
          createdAt: last.createdAt,
          expiresAt: last.expiresAt,
        };
      }
      if (recent.length >= LOGIN_CODE_DAILY_LIMIT) return { outcome: 'limit' };
      await tx.loginChallenge.updateMany({
        where: { userId, installationId, closedAt: null },
        data: { closedAt: now },
      });
      const id = randomUUID();
      const code = randomInt(1_000_000).toString().padStart(6, '0');
      await tx.loginChallenge.create({
        data: {
          id,
          userId,
          installationId,
          codeHash: this.hash(id, code),
          createdAt: now,
          expiresAt: new Date(now.getTime() + LOGIN_CODE_TTL_MS),
        },
      });
      return { outcome: 'created', id, code };
    });
  }

  /** The code never left: asking again must not have to wait. */
  async discardChallenge(id: string) {
    await this.prisma.loginChallenge.deleteMany({ where: { id } });
  }

  private latest(db: Tx, userId: string) {
    return db.accountSession.findFirst({
      where: { userId },
      orderBy: LATEST_ACCOUNT_SESSION,
    });
  }

  private async holder(tx: Tx, input: OpenSessionInput, now: Date) {
    const latest = await this.latest(tx, input.userId);
    if (!latest || latest.endReason === 'not_enforced') {
      // Signed in before the rule applied: any other live session counts.
      const [others] = await tx.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM auth.sessions
        WHERE user_id = ${input.userId}::uuid
          AND id <> ${input.sessionId}::uuid
          AND (not_after IS NULL OR not_after > ${now})`;
      const other = (others?.count ?? 0) > 0;
      return {
        state: other ? ('other' as const) : ('free' as const),
        deviceName: null,
        deviceChanged: other,
      };
    }
    const same =
      latest.installationId !== null &&
      latest.installationId === input.device?.installationId;
    return {
      state: latest.endedAt || same ? ('free' as const) : ('other' as const),
      deviceName: latest.deviceName,
      deviceChanged: !same,
    };
  }

  private async blockedBySos(tx: Tx, userId: string, now: Date) {
    const sos = await tx.sosEvent.findFirst({
      where: { actorUserId: userId, status: 'active' },
      select: {
        updatedAt: true,
        recipients: { select: { recipientUserId: true } },
      },
    });
    if (!sos) return false;
    const silence = now.getTime() - sos.updatedAt.getTime();
    if (silence < SOS_BLOCK_WITHOUT_MANAGER_MS) return true;
    const managers = new Set(
      await findGuardianUserIds(tx, userId, { alertsOnly: true }),
    );
    return sos.recipients.some((row) => managers.has(row.recipientUserId));
  }

  /** Null when the code is right; it is then used up. */
  private async checkCode(tx: Tx, input: OpenSessionInput, now: Date) {
    const challenge = await tx.loginChallenge.findFirst({
      where: {
        id: input.answer!.challengeId,
        userId: input.userId,
        installationId: input.device!.installationId,
        closedAt: null,
        expiresAt: { gt: now },
      },
    });
    if (!challenge) return { outcome: 'code_expired' as const };
    const given = Buffer.from(this.hash(challenge.id, input.answer!.code));
    const right = timingSafeEqual(given, Buffer.from(challenge.codeHash));
    const failedAttempts = challenge.failedAttempts + (right ? 0 : 1);
    const attemptsLeft = LOGIN_CODE_MAX_ATTEMPTS - failedAttempts;
    await tx.loginChallenge.update({
      where: { id: challenge.id },
      data: {
        failedAttempts,
        closedAt: right || attemptsLeft === 0 ? now : null,
      },
    });
    if (right) return null;
    return attemptsLeft === 0
      ? { outcome: 'code_expired' as const }
      : { outcome: 'code_wrong' as const, attemptsLeft };
  }

  /** Keyed with a server secret: a leaked table gives no codes away. */
  private hash(challengeId: string, code: string): string {
    const secret = this.config.get<string>('supabase.serviceRoleKey') || '';
    return createHmac('sha256', `login-code:${secret}`)
      .update(`${challengeId}:${code}`)
      .digest('hex');
  }
}
