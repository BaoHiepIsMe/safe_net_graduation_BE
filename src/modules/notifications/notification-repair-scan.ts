import { NOTIFICATION_DELIVERY_MAX_AGE_MS } from './notifications.constants';

const WINDOW_MS = 30 * 60 * 1000;
const GRACE_MS = 30_000;
const PAGE_SIZE = 20;

type ListIds = (
  from: Date,
  to: Date,
  limit: number,
  after?: string,
) => Promise<string[]>;

/**
 * Always process recent incidents first. On startup and every half hour,
 * also catch up on older open incidents within the push lifetime.
 * Independent cursors prevent a full page of persistent failures or falls
 * without eligible managers from blocking later incidents.
 */
export class NotificationRepairScan {
  private recentAfter?: string;
  private olderAfter?: string;
  private nextCatchUp = 0;

  async *ids(now: Date, list: ListIds) {
    const time = now.getTime();
    const boundary = new Date(time - WINDOW_MS);
    const recent = await list(
      boundary,
      new Date(time - GRACE_MS),
      PAGE_SIZE,
      this.recentAfter,
    );
    this.recentAfter = recent.length === PAGE_SIZE ? recent.at(-1) : undefined;
    yield* recent;

    if (time < this.nextCatchUp) return;
    const older = await list(
      new Date(time - NOTIFICATION_DELIVERY_MAX_AGE_MS),
      boundary,
      PAGE_SIZE,
      this.olderAfter,
    );
    this.olderAfter = older.length === PAGE_SIZE ? older.at(-1) : undefined;
    if (!this.olderAfter) this.nextCatchUp = time + WINDOW_MS;
    for (const id of older) {
      if (!recent.includes(id)) yield id;
    }
  }
}
