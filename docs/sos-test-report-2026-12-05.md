# Báo cáo kiểm thử SOS đa kênh — 2026-12-05

Phạm vi: toàn bộ thay đổi SOS đa kênh, gồm backend (NestJS) và app Flutter (SMS/gọi qua SIM, SOS chờ mạng, vị trí cập nhật, "Đã nhận", push báo động, kiểm tra số dư).

## Kết quả tự động

| Phần | Lệnh | Kết quả |
| --- | --- | --- |
| BE | `prisma:validate` | Đạt |
| BE | `lint:check` | Đạt, 0 lỗi |
| BE | `typecheck` | Đạt |
| BE | `npm test` | 113 suite, 911/911 test đạt |
| BE | `test:e2e` | 15 suite, 134/134 test đạt |
| BE | `build` | Đạt |
| FE | `flutter analyze --no-pub` | Không có lỗi |
| FE | `flutter test --no-pub` | 1020 đạt, 1 bỏ qua (có sẵn từ trước) |
| FE | `flutter build apk --debug --no-pub` | Đạt (Kotlin biên dịch được) |

Các bộ test tích hợp với Supabase thật (`test:integration:*`) không chạy, vì cần project test riêng.

## Lỗi tìm thấy khi rà code và đã sửa

### 1. Mở app từ báo động SOS khi app đã tắt hẳn: hiện khoá vân tay trước

- Hiện tượng: máy B đang tắt app, nhận báo động SOS toàn màn hình. App mở lên, đòi vân tay trước khi hiện chi tiết SOS. Lỗi chỉ xảy ra khi B bật khoá sinh trắc học.
- Nguyên nhân: miễn khoá chỉ có hiệu lực khi màn chi tiết đã mở. Khi khởi động nguội, khoá được khôi phục trước khi điều hướng tới chi tiết.
- Sửa (`lib/app/app.dart`):
  - `_restoreAppLock` đọc cờ "mở bởi báo động" trước khi khôi phục khoá.
  - Miễn khoá kéo dài cả lúc đang chờ màn chi tiết mở.
  - Nếu sau 20 giây màn chi tiết vẫn chưa mở (vd. đã đăng xuất), khoá bật lại.

### 2. Còi báo động có thể hú đè lên cuộc gọi khẩn cấp

- Hiện tượng: SOS bấm tay, chế độ còi mặc định "chỉ khi không gửi được gì". A không có quyền SMS (hoặc SMS lỗi hết) và mất mạng, nhưng vẫn gọi được. Sau 15 giây, còi hú trong lúc A đang gọi người thân, át cả cuộc gọi.
- Sửa (`sos_alert_dispatcher.dart`):
  - Còi chờ các vòng gọi xong.
  - Nếu có người nghe máy, còi không hú.
  - Trước khi hú, kiểm tra lại: SOS đã lên server hoặc đã có SMS tới ai thì không hú.
- Test mới: "without SMS the siren waits for the calls, and an answered call keeps it off".

### 3. SOS thứ hai làm hỏng chuỗi SMS/gọi của SOS đang chạy

- Hiện tượng: protection service đang gửi SOS té ngã (đang gọi người thân). Trong lúc đó người dùng bấm SOS tay, trước khi app biết SOS té ngã đã có.
  - Job mới ghi đè job té ngã, nên chuỗi gọi của té ngã dừng.
  - SMS cảnh báo bị gửi lần hai.
  - SMS "đã an toàn" của SOS gốc không còn được gửi.
  - Server từ chối SOS tay với `SOS_ALREADY_ACTIVE`.
- Sửa: khi bắt đầu SOS mới mà job cũ còn mở và server xác nhận SOS cũ vẫn active, giữ nguyên job cũ, không gửi lại.
  - Mất mạng, hoặc không biết trạng thái: vẫn gửi SMS cho SOS mới. Thà trùng SMS còn hơn không có SMS nào.
- Test mới: "a new SOS keeps the previous sequence while the BE has it active".

## Rủi ro còn lại (chưa sửa, cần theo dõi khi test máy thật)

1. App và protection service đều chạy `tick()` mỗi phút. Hiếm khi cả hai gửi lại cùng một SMS lỗi trong cùng một phút.
   - Đã giảm bằng `lastSmsRetryAt` (3 phút/lần), nhưng giữa hai isolate không có khoá.
   - Nếu thấy SMS gửi lại bị trùng, chuyển việc gửi lại cho riêng service.
2. Đã ghi trong `technical-debt.md`:
   - chuỗi gọi của SOS bấm tay dừng nếu app bị tắt giữa chừng;
   - SharedPreferences giữa hai isolate có thể mất một báo cáo;
   - `endCall` bị chặn trên một số ROM;
   - mẫu USSD tuỳ nhà mạng;
   - cần khai báo quyền SMS với Google Play.
3. Những thứ chỉ máy thật mới kiểm được:
   - SMS/gọi thật, chọn SIM 2;
   - màn hình đè lên màn khoá, full-screen intent trên Android 14+;
   - còi/đèn flash/giọng đọc;
   - USSD.
   - Làm theo `docs/sos-real-device-test-guide.md`. Riêng ca 1 bước 2 (B đang bật khoá vân tay và app đã tắt hẳn) giờ kiểm cả lỗi 1 ở trên.

## File đã sửa trong đợt kiểm thử này

- `lib/app/app.dart`
- `lib/features/sos_alerts/domain/sos_alert_dispatcher.dart`
- `test/unit/sos_alerts_test.dart` (thêm 2 test)
- `backend/docs/sos-test-report-2026-12-05.md` (file này)

Chưa commit.
