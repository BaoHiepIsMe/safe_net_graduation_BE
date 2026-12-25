import {
  carriesLink,
  carriesSecret,
  characters,
  cleanText,
  redact,
} from './sensitive-text';

describe('redact', () => {
  it.each([
    'Ứng dụng rất dễ dùng, bản đồ chính xác 👍',
    'Mong có thêm hướng dẫn cài đặt cảnh báo.',
    'Nhắc uống thuốc hay bị trễ 5 phút, dùng từ năm 2025.',
    'Pin tụt nhanh từ 80% xuống 20% trong 3 giờ',
    '<script>alert(1)</script> & <b>đậm</b>',
    'Mật khẩu khó nhớ quá, nên có đăng nhập vân tay',
    'Cả nhà ba người dùng đều thích',
  ])('keeps an ordinary comment: %s', (text) => {
    expect(redact(text)).toBe(text);
  });

  it.each([
    ['Gọi tôi 0912 345 678 nhé', '0912'],
    ['Gọi +84-912.345.678', '912'],
    ['số ０９１２３４５６７８', '0912'],
    ['091\u200b2345678 gọi nhé', '2345678'],
    ['Thư: an.nguyen@example.com', 'example'],
    ['Xem https://x.test/reset?token=abc123', 'token'],
    ['vào bit.ly/abc nhé', 'bit.ly'],
    ['Ở 10.762622, 106.660172 bản đồ sai', '762622'],
    ['Khóa sk_live_51H8xyzABCDEFGH1234567', 'sk_live'],
    ['Theo dõi @nguyenvana nhé', 'nguyenvana'],
    ['Nhận được số 482913 rồi', '482913'],
  ])('cuts contact details out of "%s"', (text, secret) => {
    const shown = redact(text);
    expect(shown).not.toBeNull();
    expect(shown).toContain('[đã ẩn]');
    expect(shown).not.toContain(secret);
  });

  it.each([
    'Mật khẩu của tôi là abc12345',
    'OTP 482913 không dùng được',
    'Tôi tên Nguyễn Văn A',
    'Tên con là Bi, 6 tuổi',
    'Nhà tôi ở cuối làng',
    'Số nhà 12 không hiện trên bản đồ',
    'Phường Bến Nghé báo sai',
    'Mẹ bị trầm cảm nên cần cảnh báo',
    'Kết bạn zalo với tôi',
    'an (at) example chấm com',
    'không chín một hai ba bốn năm sáu bảy tám',
    'CCCD của tôi bị lộ',
  ])('withholds a text it cannot clean: %s', (text) => {
    expect(redact(text)).toBeNull();
  });
});

it('spots secrets but not talk about them', () => {
  expect(carriesSecret('mã xác thực là 123456')).toBe(true);
  expect(carriesSecret('password: hunter2')).toBe(true);
  expect(carriesSecret('Tôi quên mật khẩu, không đăng nhập được')).toBe(false);
  expect(carriesSecret('Không nhận được mã xác thực')).toBe(false);
});

it('counts code points and drops control characters', () => {
  expect(characters('Tốt 👍')).toBe(5);
  expect(cleanText('  a\r\nb\u0000\u0007c\t ')).toBe('a\nbc');
});

describe('carriesLink', () => {
  it.each(['Mở https://a.example', 'vào safenet.vn nhé', 'viết cho a@b.vn'])(
    'finds the address in: %s',
    (text) => expect(carriesLink(text)).toBe(true),
  );
  it.each(['Bản 2.1.0 đã có.', 'Từ 23:00 đến 24:00. SOS vẫn chạy.'])(
    'lets through: %s',
    (text) => expect(carriesLink(text)).toBe(false),
  );
});
