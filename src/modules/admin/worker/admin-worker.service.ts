import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../../infrastructure/mail/mail.service';
import { RESOLVED_CLOSES_AFTER_DAYS } from '../../support-tickets/support-tickets.constants';
import { SupportTicketsService } from '../../support-tickets/support-tickets.service';
import { RestrictionNoticesService } from '../security/restriction-notices.service';
import { StaffInvitesService } from '../staff/staff-invites.service';
import { AdminDb } from '../core/admin-db.service';
import { guidanceMail, ratingMail } from './admin-mail';
import {
  MAIL_BATCH_SIZE,
  MAIL_LEASE_MS,
  MAIL_MAX_ATTEMPTS,
  MAIL_PER_DAY,
  RETENTION_DAYS,
  WORKER_INTERVAL_MS,
} from './admin-worker.constants';

const DAY_MS = 24 * 60 * 60_000;

/**
 * The background work of the portal, once a minute: hands out unassigned
 * work, mails what was queued, tells users about replies and deletes what has
 * been kept long enough. Every step may run again after a crash. Nothing here
 * runs on behalf of a staff member, and no other part of the API waits for it.
 */
@Injectable()
export class AdminWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AdminWorkerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private cleanedAt = 0;

  constructor(
    private readonly db: AdminDb,
    private readonly mail: MailService,
    private readonly tickets: SupportTicketsService,
    private readonly config: ConfigService,
    private readonly restrictionNotices: RestrictionNoticesService,
    private readonly staffInvites: StaffInvitesService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.runDue(), WORKER_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    const steps: [string, () => Promise<unknown>][] = [
      ['assignment', () => this.assignWaiting()],
      ['reply notices', () => this.tickets.notifyReplies(now)],
      ['restriction notices', () => this.restrictionNotices.send(now)],
      ['staff invitations', () => this.staffInvites.send(now)],
      ['mail', () => this.sendMail(now)],
      ['old proposals', () => this.expireProposals(now)],
      ['closing', () => this.closeResolved(now)],
      ['clean-up', () => this.cleanUp(now)],
    ];
    try {
      for (const [name, step] of steps) {
        try {
          await step();
        } catch {
          // Without details: a database error can quote the row.
          this.logger.warn(`Portal worker step failed: ${name}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private assignWaiting() {
    return this.db.system.$queryRaw`
      SELECT admin.assign_waiting_support_work(), admin.assign_waiting_incidents()`;
  }

  async sendMail(now: Date) {
    if (!this.mail.available) return;
    const since = new Date(now.getTime() - DAY_MS);
    const [mine, signIn] = await Promise.all([
      this.db.system.adminMail.count({ where: { sentAt: { gt: since } } }),
      this.db.system.loginEmail.count({ where: { sentAt: { gt: since } } }),
    ]);
    const limit = this.config.get<number>('mail.dailyLimit') ?? 500;
    // Sign-in mail goes first: codes must never wait behind a rating.
    const room = Math.min(MAIL_PER_DAY - mine, limit / 2 - mine - signIn);
    if (room <= 0) return;
    const due = await this.db.system.$queryRaw<
      {
        id: string;
        kind: 'rating' | 'verify_email' | 'recovery_guide';
        userId: string;
        revision: string | null;
        attempts: number;
      }[]
    >`
      UPDATE admin.mail_outbox SET attempts = attempts + 1,
        next_attempt_at = ${new Date(now.getTime() + MAIL_LEASE_MS)}
      WHERE id IN (
        SELECT id FROM admin.mail_outbox
        WHERE status = 'pending' AND next_attempt_at <= ${now}
        ORDER BY next_attempt_at LIMIT ${Math.min(Math.floor(room), MAIL_BATCH_SIZE)}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, kind, user_id AS "userId", revision, attempts::int`;
    for (const row of due) {
      // The row may be gone by now: the rating was withdrawn or replaced.
      const finish = (data: {
        status?: string;
        sentAt?: Date;
        nextAttemptAt?: Date;
      }) =>
        this.db.system.adminMail.updateMany({ where: { id: row.id }, data });
      try {
        const letter =
          row.kind === 'rating'
            ? await this.ratingLetter(row.userId, row.revision)
            : await this.guidanceLetter(row.userId, row.kind);
        if (!letter) {
          await finish({ status: 'dropped' });
          continue;
        }
        await this.mail.send(letter.to, letter.content);
        await finish({ status: 'sent', sentAt: now });
      } catch {
        this.logger.warn('A portal e-mail was not sent');
        await finish(
          row.attempts >= MAIL_MAX_ATTEMPTS
            ? { status: 'failed' }
            : {
                nextAttemptAt: new Date(now.getTime() + row.attempts * 300_000),
              },
        );
      }
    }
  }

  /** From the rating as it is now; null when it was changed or taken back. */
  private async ratingLetter(userId: string, revision: string | null) {
    const to = this.config.get<string>('support.email');
    const [rating] = await this.db.system.$queryRaw<
      {
        stars: number;
        highlights: string[];
        comment: string | null;
        hasComment: boolean;
      }[]
    >`
      SELECT r.stars::int, r.highlights, f.comment,
        r.sealed_comment IS NOT NULL AS "hasComment"
      FROM public.app_ratings r
      LEFT JOIN admin.rating_feedback f ON f.user_id = r.user_id
      WHERE r.user_id = ${userId}::uuid AND r.revision = ${revision}::uuid`;
    return to && rating ? { to, content: ratingMail(rating) } : null;
  }

  private async guidanceLetter(
    userId: string,
    kind: 'verify_email' | 'recovery_guide',
  ) {
    const account = await this.db.system.profile.findFirst({
      where: { id: userId, accountStatus: 'active' },
      select: {
        email: true,
        emailVerifiedAt: true,
        UserSetting: { select: { language: true } },
      },
    });
    const fits =
      account?.email &&
      (account.emailVerifiedAt !== null) === (kind === 'recovery_guide');
    return fits
      ? {
          to: account.email!,
          content: guidanceMail(kind, account.UserSetting?.language ?? 'vi'),
        }
      : null;
  }

  /** Only a label: nobody can decide on one past its time anyway. */
  private expireProposals(now: Date) {
    return this.db.system.adminApproval.updateMany({
      where: { status: 'pending', expiresAt: { lte: now } },
      data: { status: 'expired', settledAt: now },
    });
  }

  private closeResolved(now: Date) {
    const before = new Date(
      now.getTime() - RESOLVED_CLOSES_AFTER_DAYS * DAY_MS,
    );
    return this.db.system.$executeRaw`
      WITH closed AS (
        UPDATE public.support_tickets SET status = 'closed', closed_at = ${now}
        WHERE status = 'resolved' AND resolved_at < ${before} RETURNING id
      )
      INSERT INTO admin.ticket_events (ticket_id, kind, detail)
      SELECT id, 'status', 'closed' FROM closed`;
  }

  /** Once an hour. Staff have no part in it and no way to start it. */
  private async cleanUp(now: Date) {
    if (now.getTime() - this.cleanedAt < 60 * 60_000) return;
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const { system } = this.db;
    const removed = {
      sessions: (
        await system.adminSession.deleteMany({
          where: { expiresAt: { lt: before(RETENTION_DAYS.sessions) } },
        })
      ).count,
      invites: (
        await system.adminInvite.deleteMany({
          where: { expiresAt: { lt: before(RETENTION_DAYS.sessions) } },
        })
      ).count,
      signInCounters: (
        await system.adminLoginThrottle.deleteMany({
          where: { windowEndsAt: { lt: now } },
        })
      ).count,
      mail: (
        await system.adminMail.deleteMany({
          where: { createdAt: { lt: before(RETENTION_DAYS.mail) } },
        })
      ).count,
      tickets: (
        await system.supportTicket.deleteMany({
          where: { closedAt: { lt: before(RETENTION_DAYS.closedTickets) } },
        })
      ).count,
      incidents: (
        await system.adminIncident.deleteMany({
          where: { closedAt: { lt: before(RETENTION_DAYS.closedIncidents) } },
        })
      ).count,
      restrictions: (
        await system.adminRestriction.deleteMany({
          where: { endsAt: { lt: before(RETENTION_DAYS.restrictions) } },
        })
      ).count,
      announcements: (
        await system.adminAnnouncement.deleteMany({
          where: { finishedAt: { lt: before(RETENTION_DAYS.announcements) } },
        })
      ).count,
      proposals: await system.$executeRaw`
        DELETE FROM admin.approvals a
        WHERE a.settled_at < ${before(RETENTION_DAYS.proposals)}
          AND NOT EXISTS (SELECT 1 FROM admin.restrictions r WHERE r.approval_ref = a.ref)`,
      counters: (
        await system.adminServiceCounter.deleteMany({
          where: { slot: { lt: before(RETENTION_DAYS.counters) } },
        })
      ).count,
      audit: (
        await system.$queryRaw<{ removed: number }[]>`
          SELECT admin.purge_audit_logs(${before(RETENTION_DAYS.audit)}) AS removed`
      )[0].removed,
    };
    this.cleanedAt = now.getTime();
    if (Object.values(removed).some(Boolean)) {
      this.logger.log({
        message: 'Portal data past its time removed',
        removed,
      });
    }
  }
}
