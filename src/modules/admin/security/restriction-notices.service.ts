import { Injectable } from '@nestjs/common';
import { NotificationsService } from '../../notifications/notifications.service';
import { createOnce } from '../../notifications/source-notifications';
import { AdminDb } from '../core/admin-db.service';

const REASONS: Record<string, [string, string]> = {
  spam: [
    'gửi tin hoặc lời mời hàng loạt',
    'sending bulk messages or invitations',
  ],
  harassment: ['quấy rối người khác', 'harassing others'],
  impersonation: ['mạo danh người khác', 'impersonating someone else'],
  code_abuse: ['lạm dụng mã xác thực', 'misusing verification codes'],
};
const FEATURES: Record<string, [string, string]> = {
  chat_send: ['gửi tin nhắn', 'send messages'],
  family_invite: ['mời người vào gia đình', 'invite people to a family'],
};

interface Row {
  ref: string;
  userId: string;
  approvalId: string;
  level: string;
  features: string[];
  reasonCode: string;
  endsAt: Date;
}

/**
 * Tells people what was decided about their account, until when and how to
 * object; never who reported them. The worker repeats it until it holds.
 */
@Injectable()
export class RestrictionNoticesService {
  constructor(
    private readonly db: AdminDb,
    private readonly notifications: NotificationsService,
  ) {}

  async send(now = new Date()) {
    for (const lifted of [false, true]) {
      const due = await this.db.system.$queryRaw<Row[]>`
        SELECT r.ref, r.user_id AS "userId", a.id AS "approvalId", r.level,
          r.features, r.reason_code AS "reasonCode", r.ends_at AS "endsAt"
        FROM admin.restrictions r
        JOIN admin.approvals a ON a.ref = CASE WHEN ${lifted}
          THEN (SELECT l.ref FROM admin.approvals l
                WHERE l.kind = 'restriction_lift' AND l.subject_ref = r.ref AND l.status = 'applied' LIMIT 1)
          ELSE r.approval_ref END
        WHERE CASE WHEN ${lifted}
          THEN r.lifted_at > now() - interval '7 days' AND r.lift_notified_at IS NULL
          ELSE r.starts_at > now() - interval '7 days' AND r.notified_at IS NULL END
        ORDER BY r.starts_at LIMIT 50`;
      for (const row of due) await this.notify(row, lifted, now);
    }
  }

  private async notify(row: Row, lifted: boolean, now: Date) {
    const created = await this.db.system.$transaction(async (tx) => {
      const { count } = await tx.adminRestriction.updateMany({
        where: {
          ref: row.ref,
          ...(lifted ? { liftNotifiedAt: null } : { notifiedAt: null }),
        },
        data: lifted ? { liftNotifiedAt: now } : { notifiedAt: now },
      });
      if (!count) return [];
      const [vi, en] = lifted ? liftText(row) : startText(row);
      return createOnce(tx, [row.userId], {
        familyId: null,
        senderUserId: null,
        type: 'account_notice',
        source: 'admin_approval',
        sourceId: row.approvalId,
        title: 'Thông báo về tài khoản của bạn',
        message: vi,
        english: { title: 'About your account', message: en },
        metadata: {},
      });
    });
    await this.notifications.publishCommitted(created);
  }
}

const day = (date: Date, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(date);

function appeal(ref: string) {
  return [
    `Nếu thấy không đúng, hãy gửi khiếu nại trong Yêu cầu hỗ trợ kèm mã ${ref}.`,
    `If you think this is wrong, send a complaint under Support requests with the code ${ref}.`,
  ];
}

function startText(row: Row): [string, string] {
  const [viReason, enReason] = REASONS[row.reasonCode];
  const [viAppeal, enAppeal] = appeal(row.ref);
  if (row.level === 'warning') {
    return [
      `SafeNet nhắc nhở tài khoản của bạn vì ${viReason}. Bạn vẫn dùng được mọi tính năng. ${viAppeal}`,
      `SafeNet warns your account for ${enReason}. You can still use every feature. ${enAppeal}`,
    ];
  }
  const names = row.features.map((feature) => FEATURES[feature]);
  return [
    `Vì ${viReason}, bạn không thể ${names.map(([vi]) => vi).join(' và ')} đến ${day(row.endsAt, 'vi-VN')}. ` +
      `SOS, cuộc gọi, vị trí và cảnh báo vẫn hoạt động bình thường. ${viAppeal}`,
    `For ${enReason}, you cannot ${names.map(([, en]) => en).join(' or ')} until ${day(row.endsAt, 'en-GB')}. ` +
      `SOS, calls, location and alerts keep working. ${enAppeal}`,
  ];
}

function liftText(row: Row): [string, string] {
  return [
    `Hạn chế ${row.ref} trên tài khoản của bạn đã được gỡ. Bạn dùng lại được mọi tính năng.`,
    `The restriction ${row.ref} on your account was lifted. You can use every feature again.`,
  ];
}
