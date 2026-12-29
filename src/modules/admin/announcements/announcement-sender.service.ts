import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { NotificationsService } from '../../notifications/notifications.service';
import { createOnce } from '../../notifications/source-notifications';
import { AdminDb } from '../core/admin-db.service';

const INTERVAL_MS = 30_000;
/** People per transaction. One batch at a time keeps the API's pool free. */
const BATCH_SIZE = 25;
const RETRY_BATCH_SIZE = 50;

interface Due {
  id: string;
  ref: string;
  /** Whether it is still, word for word, what was approved. */
  approved: boolean;
  startedAt: Date | null;
  sentThrough: string | null;
  titleVi: string;
  bodyVi: string;
  titleEn: string;
  bodyEn: string;
  link: string | null;
}

/**
 * Sends approved announcements, a batch at a time and apart from every other
 * notification. The place reached and the notifications of a batch are one
 * transaction, and each person can have one per announcement, so a restart
 * goes on where it stopped and nobody gets it twice.
 */
@Injectable()
export class AnnouncementSenderService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AnnouncementSenderService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopping = false;

  constructor(
    private readonly db: AdminDb,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.runDue(), INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
  }

  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      while (!this.stopping && (await this.sendBatch(now)));
      await this.notifications.retryDueDeliveries(
        new Date(),
        RETRY_BATCH_SIZE,
        'announcements',
      );
    } catch {
      // Without details: a database error can quote the row.
      this.logger.warn('Sending announcements stopped; it will go on later');
    } finally {
      this.running = false;
    }
  }

  /** Whether there may be more to send. */
  private async sendBatch(now: Date) {
    const batch = await this.db.system.$transaction(async (tx) => {
      const [item] = await tx.$queryRaw<Due[]>`
        SELECT a.id, a.ref, a.started_at AS "startedAt",
          a.sent_through AS "sentThrough",
          a.title_vi AS "titleVi", a.body_vi AS "bodyVi",
          a.title_en AS "titleEn", a.body_en AS "bodyEn", a.link,
          EXISTS (SELECT 1 FROM admin.approvals p
            WHERE p.ref = a.approval_ref AND p.kind = 'announcement'
              AND p.subject_ref = a.ref AND p.status = 'applied'
              AND p.payload = admin.announcement_content(a)) AS approved
        FROM admin.announcements a
        WHERE a.status = 'sending'
          OR (a.status = 'scheduled' AND coalesce(a.send_at, a.created_at) <= ${now})
        ORDER BY a.started_at NULLS LAST, a.send_at, a.created_at
        LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!item) return null;
      if (!item.approved) {
        await tx.adminAnnouncement.update({
          where: { id: item.id },
          data: { status: 'cancelled', finishedAt: now, updatedAt: now },
          select: { id: true },
        });
        await this.db.recordSystem(
          {
            action: 'announcements.send',
            objectType: 'announcement',
            objectRef: item.ref,
            reasonCode: 'not_as_approved',
          },
          'denied',
          null,
          tx,
        );
        return [];
      }
      const people = await tx.profile.findMany({
        where: {
          accountStatus: 'active',
          ...(item.sentThrough && { id: { gt: item.sentThrough } }),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      const created = await createOnce(
        tx,
        people.map(({ id }) => id),
        {
          familyId: null,
          senderUserId: null,
          type: 'announcement',
          source: 'admin_announcement',
          sourceId: item.id,
          title: item.titleVi,
          message: item.bodyVi,
          english: { title: item.titleEn, message: item.bodyEn },
          metadata: item.link ? { link: item.link } : {},
        },
      );
      const last = people.length < BATCH_SIZE;
      await tx.adminAnnouncement.update({
        where: { id: item.id },
        data: {
          status: last ? 'sent' : 'sending',
          startedAt: item.startedAt ?? now,
          finishedAt: last ? now : null,
          updatedAt: now,
          recipients: { increment: created.length },
          ...(people.length > 0 && { sentThrough: people.at(-1)!.id }),
        },
        select: { id: true },
      });
      if (last || !item.startedAt) {
        await this.db.recordSystem(
          {
            action: 'announcements.send',
            objectType: 'announcement',
            objectRef: item.ref,
            reasonCode: last ? 'finished' : 'started',
          },
          'ok',
          null,
          tx,
        );
      }
      return created;
    });
    if (!batch) return false;
    // A push lost here waits for the retries of this same lane.
    await this.notifications.publishCommitted(batch);
    return true;
  }
}
