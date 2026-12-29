import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { DAY_MS, LOGIN_EMAIL_LEASE_MS } from './login.constants';
import type { DeviceChangedPayload } from './login-emails';

@Injectable()
export class LoginEmailsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Where [userId] gets mail. Our own copy of the address: the one at the
   * auth provider can be changed there with just the password. */
  async recipient(userId: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: userId },
      select: { email: true, UserSetting: { select: { language: true } } },
    });
    return {
      email: profile?.email ?? null,
      language: profile?.UserSetting?.language ?? null,
    };
  }

  async recordCode(userId: string, now: Date) {
    await this.prisma.loginEmail.create({
      data: { userId, kind: 'code', status: 'sent', attempts: 1, sentAt: now },
    });
  }

  async enqueue(userId: string, payload: DeviceChangedPayload) {
    await this.prisma.loginEmail.create({
      data: {
        userId,
        kind: 'device_changed',
        payload: { ...payload } satisfies Prisma.InputJsonObject,
      },
    });
  }

  /** Everything this mailbox sent, the admin portal's mail included. */
  async sentSince(since: Date) {
    const where = { sentAt: { gt: since } };
    return (
      (await this.prisma.loginEmail.count({ where })) +
      (await this.prisma.adminMail.count({ where }))
    );
  }

  /** Takes due e-mails; the lease keeps another instance off them. */
  claimDue(now: Date, take: number) {
    return this.prisma.$queryRaw<
      { id: string; userId: string; payload: unknown; attempts: number }[]
    >`
      UPDATE public.login_emails
      SET attempts = attempts + 1,
          next_attempt_at = ${new Date(now.getTime() + LOGIN_EMAIL_LEASE_MS)}
      WHERE id IN (
        SELECT id FROM public.login_emails
        WHERE status = 'pending' AND next_attempt_at <= ${now}
        ORDER BY next_attempt_at LIMIT ${take}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, user_id AS "userId", payload, attempts`;
  }

  async finish(
    id: string,
    result: { sentAt: Date } | { retryAt: Date } | 'failed',
  ) {
    await this.prisma.loginEmail.updateMany({
      where: { id },
      data:
        result === 'failed'
          ? { status: 'failed' }
          : 'sentAt' in result
            ? { status: 'sent', sentAt: result.sentAt }
            : { nextAttemptAt: result.retryAt },
    });
  }

  /** Rows only serve the 24-hour quota and retries. */
  async prune(now: Date) {
    const old = new Date(now.getTime() - 7 * DAY_MS);
    await this.prisma.loginEmail.deleteMany({
      where: { createdAt: { lt: old } },
    });
    await this.prisma.loginChallenge.deleteMany({
      where: { createdAt: { lt: old } },
    });
  }
}
