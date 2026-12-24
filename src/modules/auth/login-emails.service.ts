import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../infrastructure/mail/mail.service';
import {
  DAY_MS,
  LOGIN_EMAIL_BATCH_SIZE,
  LOGIN_EMAIL_MAX_ATTEMPTS,
  LOGIN_EMAIL_SWEEP_INTERVAL_MS,
  MAIL_RESERVED_FOR_CODES,
} from './login.constants';
import {
  deviceChangedEmail,
  type DeviceChangedPayload,
  loginCodeEmail,
} from './login-emails';
import { LoginEmailsRepository } from './login-emails.repository';

/**
 * E-mails about signing in. A code is sent while the user waits; the notice
 * that the account moved is stored first and retried, so a mail outage never
 * holds up the sign-in.
 */
@Injectable()
export class LoginEmailsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(LoginEmailsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly repository: LoginEmailsRepository,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    if (!this.mail.available) return;
    this.timer = setInterval(
      () => void this.sendDue(),
      LOGIN_EMAIL_SWEEP_INTERVAL_MS,
    );
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async recipientEmail(userId: string) {
    return (await this.repository.recipient(userId)).email;
  }

  /** Throws when the code could not be handed to the mail server. */
  async sendCode(
    userId: string,
    code: string,
    device: string | null,
    now = new Date(),
  ): Promise<void> {
    const { email, language } = await this.repository.recipient(userId);
    if (!email) throw new Error('The account has no e-mail address');
    await this.mail.send(
      email,
      loginCodeEmail(language, { code, device, at: now }),
    );
    try {
      await this.repository.recordCode(userId, now);
    } catch {
      this.logger.warn('A sent sign-in code was not counted');
    }
  }

  async queueDeviceChanged(userId: string, payload: DeviceChangedPayload) {
    await this.repository.enqueue(userId, payload);
    void this.sendDue();
  }

  async sendDue(now = new Date()) {
    if (this.running || !this.mail.available) return;
    this.running = true;
    try {
      const limit = this.config.get<number>('mail.dailyLimit') ?? 500;
      const left =
        limit -
        MAIL_RESERVED_FOR_CODES -
        (await this.repository.sentSince(new Date(now.getTime() - DAY_MS)));
      if (left > 0) {
        const due = await this.repository.claimDue(
          now,
          Math.min(left, LOGIN_EMAIL_BATCH_SIZE),
        );
        for (const row of due) await this.sendNotice(row, now);
      }
      await this.repository.prune(now);
    } catch {
      this.logger.warn('Sign-in e-mail sweep failed');
    } finally {
      this.running = false;
    }
  }

  private async sendNotice(
    row: { id: string; userId: string; payload: unknown; attempts: number },
    now: Date,
  ) {
    try {
      const { email, language } = await this.repository.recipient(row.userId);
      if (!email) return await this.repository.finish(row.id, 'failed');
      await this.mail.send(
        email,
        deviceChangedEmail(language, row.payload as DeviceChangedPayload),
      );
      await this.repository.finish(row.id, { sentAt: now });
    } catch {
      this.logger.warn('A sign-in e-mail was not sent; retrying later');
      await this.repository.finish(
        row.id,
        row.attempts >= LOGIN_EMAIL_MAX_ATTEMPTS
          ? 'failed'
          : { retryAt: new Date(now.getTime() + 5 * 60_000 * row.attempts) },
      );
    }
  }
}
