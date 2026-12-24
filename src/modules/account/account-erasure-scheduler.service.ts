import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { CHAT_MEDIA_BUCKET } from '../chat/chat.constants';
import { FALL_SNAPSHOT_BUCKET } from '../fall-events/fall-events.constants';
import {
  AVATAR_BUCKET,
  DELETION_BATCH_SIZE,
  DELETION_SWEEP_INTERVAL_MS,
} from './account.constants';
import { AccountErasureRepository } from './account-erasure.repository';

/**
 * Hourly sweep that erases accounts whose 30-day wait has run out.
 *
 * The sign-in goes first, so nobody can come back to a half-erased account,
 * and the database last: a failed step leaves the account waiting and the
 * next sweep repeats every step, each of which may run twice.
 */
@Injectable()
export class AccountErasureSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AccountErasureSchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly repository: AccountErasureRepository,
    private readonly supabase: SupabaseService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => void this.runDue(),
      DELETION_SWEEP_INTERVAL_MS,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async runDue(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      for (const userId of await this.repository.due(
        now,
        DELETION_BATCH_SIZE,
      )) {
        try {
          await this.erase(userId, now);
        } catch {
          this.logger.warn('An account could not be erased; retrying later');
        }
      }
    } catch {
      this.logger.warn('Account erasure sweep failed');
    } finally {
      this.running = false;
    }
  }

  private async erase(userId: string, now: Date) {
    // Soft: the auth row keeps its id, which the emptied profile refers to,
    // and loses the email, phone, password and sessions.
    const { error } = await this.supabase
      .getAdminAuthClient()
      .auth.admin.deleteUser(userId, true);
    if (error) throw error;

    const media = await this.repository.mediaPaths(userId);
    await this.removeFiles(AVATAR_BUCKET, [`${userId}/avatar.jpg`]);
    await this.removeFiles(CHAT_MEDIA_BUCKET, media.chat);
    await this.removeFiles(FALL_SNAPSHOT_BUCKET, media.falls);
    await this.repository.erase(userId, now);
  }

  private async removeFiles(bucket: string, paths: string[]) {
    // Storage removes at most 1000 objects a call.
    for (let start = 0; start < paths.length; start += 1000) {
      const { error } = await this.supabase
        .getAdminAuthClient()
        .storage.from(bucket)
        .remove(paths.slice(start, start + 1000));
      if (error) throw error;
    }
  }
}
