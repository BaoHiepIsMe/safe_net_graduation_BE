import { createHash, randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../../infrastructure/mail/mail.service';
import { AdminDb } from '../core/admin-db.service';
import { staffInviteMail } from '../worker/admin-mail';

const MAX_ATTEMPTS = 5;

/**
 * Mails the link of an approved invitation. The token is made here, kept only
 * as a hash, and seen by nobody but the person invited: whoever proposed or
 * approved them cannot take the account over.
 */
@Injectable()
export class StaffInvitesService {
  private readonly logger = new Logger(StaffInvitesService.name);

  constructor(
    private readonly db: AdminDb,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  async send(now = new Date()) {
    const [origin] = this.config.get<string[]>('admin.webOrigins') ?? [];
    if (!this.mail.available || !origin) return;
    const due = await this.db.system.adminInvite.findMany({
      where: {
        mailState: 'pending',
        usedAt: null,
        expiresAt: { gt: now },
        staff: { status: 'invited' },
      },
      select: {
        id: true,
        mailAttempts: true,
        staff: { select: { code: true, email: true, displayName: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: 10,
    });
    for (const { id, mailAttempts, staff } of due) {
      const token = randomBytes(32).toString('base64url');
      // Another instance may have taken it. A link sent before a crash dies
      // here, since only the newest token counts.
      const { count } = await this.db.system.adminInvite.updateMany({
        where: { id, mailState: 'pending', mailAttempts },
        data: {
          tokenHash: createHash('sha256').update(token).digest('hex'),
          mailAttempts: mailAttempts + 1,
        },
      });
      if (!count) continue;
      let mailState = 'sent';
      try {
        await this.mail.send(
          staff.email,
          staffInviteMail(
            staff.displayName,
            `${origin}/accept-invite#${token}`,
          ),
        );
      } catch {
        this.logger.warn('A staff invitation was not sent');
        if (mailAttempts + 1 < MAX_ATTEMPTS) continue;
        mailState = 'failed';
      }
      await this.db.system.adminInvite.updateMany({
        where: { id, mailState: 'pending' },
        data: { mailState },
      });
      await this.db.recordSystem(
        {
          action: 'staff.invite_mailed',
          objectType: 'staff',
          objectRef: staff.code,
        },
        mailState === 'sent' ? 'ok' : 'failed',
      );
    }
  }
}
