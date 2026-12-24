import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';

/** Shorter than the app's own 15-second request timeout. */
const SMTP_TIMEOUT_MS = 8_000;

export interface MailContent {
  subject: string;
  text: string;
  html: string;
}

/** Sends e-mail through the configured SMTP account. */
@Injectable()
export class MailService {
  private transport?: Transporter;

  constructor(private readonly config: ConfigService) {}

  get available(): boolean {
    return Boolean(
      this.config.get<string>('mail.host') &&
      this.config.get<string>('mail.user') &&
      this.config.get<string>('mail.password'),
    );
  }

  /** Throws when the mail server did not take the message. */
  async send(to: string, content: MailContent): Promise<void> {
    if (!this.available) throw new Error('SMTP is not configured');
    await this.connection().sendMail({
      from: {
        name: this.config.get<string>('mail.fromName') || 'SafeNet',
        address: this.config.get<string>('mail.user') || '',
      },
      to: { name: '', address: to },
      ...content,
    });
  }

  private connection(): Transporter {
    const port = this.config.get<number>('mail.port') ?? 587;
    return (this.transport ??= createTransport({
      host: this.config.get<string>('mail.host'),
      port,
      // 465 speaks TLS from the start; any other port must upgrade to it.
      secure: port === 465,
      requireTLS: port !== 465,
      auth: {
        user: this.config.get<string>('mail.user') || '',
        pass: this.config.get<string>('mail.password') || '',
      },
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
    }));
  }
}
