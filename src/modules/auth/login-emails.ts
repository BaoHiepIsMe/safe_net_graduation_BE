import type { MailContent } from '../../infrastructure/mail/mail.service';
import { VIETNAM_TIME_ZONE } from '../../common/utils/age.util';

type Language = string | null | undefined;

export interface DeviceChangedPayload {
  newDevice: string | null;
  oldDevice: string | null;
  at: string;
}

export function loginCodeEmail(
  language: Language,
  input: { code: string; device: string | null; at: Date },
): MailContent {
  const at = timeText(input.at);
  return language === 'en'
    ? compose({
        subject: 'Your SafeNet sign-in code',
        title: 'Sign in on a new device',
        lines: [
          `${input.device ?? 'A new device'} is signing in to your account (${at}).`,
        ],
        code: input.code,
        after: [
          'The code works for 10 minutes, once, on that device only. Never share it with anyone.',
          'Not you? Someone knows your password. Change it in SafeNet now.',
        ],
      })
    : compose({
        subject: 'Mã đăng nhập SafeNet của bạn',
        title: 'Đăng nhập trên thiết bị mới',
        lines: [
          `${input.device ?? 'Một thiết bị mới'} đang đăng nhập vào tài khoản của bạn (${at}).`,
        ],
        code: input.code,
        after: [
          'Mã dùng được một lần trong 10 phút, chỉ trên thiết bị đó. Đừng đưa mã cho bất kỳ ai.',
          'Không phải bạn? Có người biết mật khẩu của bạn. Hãy đổi mật khẩu trong SafeNet ngay.',
        ],
      });
}

export function deviceChangedEmail(
  language: Language,
  { newDevice, oldDevice, at }: DeviceChangedPayload,
): MailContent {
  const time = timeText(new Date(at));
  return language === 'en'
    ? compose({
        subject: 'Your SafeNet account moved to another device',
        title: 'Signed in on another device',
        lines: [
          `${newDevice ?? 'Another device'} signed in to your account at ${time}.`,
          `${oldDevice ?? 'The previous device'} was signed out. It no longer shares its location, detects falls or receives SOS alerts.`,
        ],
        after: [
          'Not you? Reset your password with "Forgot password" in SafeNet, then sign in again on your device.',
        ],
      })
    : compose({
        subject: 'Tài khoản SafeNet đã chuyển sang thiết bị khác',
        title: 'Đăng nhập trên thiết bị khác',
        lines: [
          `${newDevice ?? 'Một thiết bị khác'} đã đăng nhập vào tài khoản của bạn lúc ${time}.`,
          `${oldDevice ?? 'Thiết bị cũ'} đã bị đăng xuất, không còn chia sẻ vị trí, phát hiện té ngã hay nhận báo động SOS.`,
        ],
        after: [
          'Không phải bạn? Hãy dùng "Quên mật khẩu" trong SafeNet để đặt mật khẩu mới, rồi đăng nhập lại trên thiết bị của bạn.',
        ],
      });
}

/** `hi•••@gmail.com`: enough to recognise the mailbox, not to learn it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const name = email.slice(0, at);
  return `${name.slice(0, name.length > 2 ? 2 : 1)}•••${email.slice(at)}`;
}

function timeText(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: VIETNAM_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(value);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part('hour')}:${part('minute')} ${part('day')}/${part('month')}/${part('year')}`;
}

function compose(input: {
  subject: string;
  title: string;
  lines: string[];
  code?: string;
  after: string[];
}): MailContent {
  const paragraph = (text: string) =>
    `<p style="margin:0 0 12px;color:#334155;font-size:15px;line-height:1.5">${escapeHtml(text)}</p>`;
  return {
    subject: input.subject,
    text: [
      input.title,
      ...input.lines,
      ...(input.code ? [input.code] : []),
      ...input.after,
    ].join('\n\n'),
    html:
      '<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px">' +
      `<h1 style="margin:0 0 16px;color:#0d9488;font-size:20px">${escapeHtml(input.title)}</h1>` +
      input.lines.map(paragraph).join('') +
      (input.code
        ? `<p style="margin:16px 0;font-size:32px;font-weight:bold;letter-spacing:8px;color:#0f172a">${escapeHtml(input.code)}</p>`
        : '') +
      input.after.map(paragraph).join('') +
      '</div>',
  };
}

/** Device names come from the phone: never trusted as markup. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
