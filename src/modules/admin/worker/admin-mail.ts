import type { MailContent } from '../../../infrastructure/mail/mail.service';

const HIGHLIGHT_NAMES: Record<string, string> = {
  easyToUse: 'Dễ sử dụng',
  accurateMap: 'Bản đồ chính xác',
  fastAlerts: 'Cảnh báo nhanh',
  handyReminders: 'Nhắc nhở tiện lợi',
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Plain text and the same text as HTML, so nothing typed can run. */
function mail(subject: string, text: string): MailContent {
  return {
    subject,
    text,
    html: `<div style="white-space:pre-wrap;font-family:sans-serif">${escapeHtml(text)}</div>`,
  };
}

/** A rating for the team's mailbox: never who sent it. */
export function ratingMail(rating: {
  stars: number;
  highlights: string[];
  comment: string | null;
  hasComment: boolean;
}): MailContent {
  const comment =
    rating.comment ??
    (rating.hasComment
      ? 'Được giữ kín vì có thể chứa thông tin riêng tư.'
      : 'Không có.');
  return mail(
    `[SafeNet] Đánh giá ứng dụng ${rating.stars}/5 sao`,
    [
      `Điểm: ${rating.stars}/5 sao`,
      `Điểm thích: ${rating.highlights.map((tag) => HIGHLIGHT_NAMES[tag] ?? tag).join(', ') || 'Không chọn'}`,
      `Nhận xét (đã lọc): ${comment}`,
      '',
      'Người gửi không được nêu trong thư này. Người dùng có thể sửa hoặc rút đánh giá sau khi thư được gửi, nên số liệu đúng luôn nằm ở trang quản trị.',
    ].join('\n'),
  );
}

/** The only copy of the link: it goes to the invited address and nowhere else. */
export function staffInviteMail(name: string, link: string): MailContent {
  return mail(
    'Lời mời vào trang quản trị SafeNet',
    [
      `Chào ${name},`,
      '',
      'Bạn được mời làm việc trên trang quản trị SafeNet. Mở liên kết dưới đây để đặt mật khẩu, rồi cài ứng dụng xác thực:',
      link,
      '',
      'Liên kết dùng một lần và hết hạn sau 48 giờ. Đừng chuyển thư này cho ai. Nếu bạn không chờ lời mời nào, hãy bỏ qua thư.',
    ].join('\n'),
  );
}

/** General guides without any code, link or account detail. */
export function guidanceMail(
  kind: 'verify_email' | 'recovery_guide',
  language: string,
): MailContent {
  const english = language === 'en';
  if (kind === 'verify_email') {
    return english
      ? mail(
          'Verify your email in SafeNet',
          'Open SafeNet, go to Settings, Account and security, then choose Verify email. The app sends a code to this address.\n\nSafeNet staff never ask for that code. If you do not use SafeNet, ignore this message.',
        )
      : mail(
          'Xác minh email trong SafeNet',
          'Mở SafeNet, vào Cài đặt, Tài khoản và bảo mật, rồi chọn Xác minh email. Ứng dụng sẽ gửi mã đến địa chỉ này.\n\nNhân viên SafeNet không bao giờ hỏi mã đó. Nếu bạn không dùng SafeNet, hãy bỏ qua thư này.',
        );
  }
  return english
    ? mail(
        'How to get back into SafeNet',
        'On the SafeNet sign-in screen, choose Forgot password and enter your saved email or phone number. The app sends a code to it, then lets you set a new password.\n\nSafeNet staff never ask for your password or code. If you did not ask for help, you can ignore this message.',
      )
    : mail(
        'Cách đăng nhập lại SafeNet',
        'Tại màn hình đăng nhập SafeNet, chọn Quên mật khẩu rồi nhập email hoặc số điện thoại đã lưu. Ứng dụng sẽ gửi mã đến đó và cho bạn đặt mật khẩu mới.\n\nNhân viên SafeNet không bao giờ hỏi mật khẩu hay mã. Nếu bạn không yêu cầu hỗ trợ, hãy bỏ qua thư này.',
      );
}
