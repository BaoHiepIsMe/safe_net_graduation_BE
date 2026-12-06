# Thử SOS đa kênh trên máy thật

Cần: 2 máy Android (A = người gặp nạn, B = người nhà có app), 1 số điện thoại thứ 3 làm "người liên hệ SOS" (C, không cần app). A nên có SIM còn tiền; nếu có máy 2 SIM thì thử thêm mục 6.

Chuẩn bị:

1. Backend chạy bản mới, đã áp migration `20261205090000_sos_multichannel_alerts`.
2. Cài APK debug mới lên A và B (`flutter run` hoặc `build/app/outputs/flutter-apk/app-debug.apk`).
3. A và B cùng một gia đình, B có số điện thoại trong hồ sơ, B từ 18–60 tuổi (hoặc chưa nhập ngày sinh).
4. Trên A: thêm C (và B nếu muốn) vào "Liên hệ khẩn cấp".
5. Trên A: Hồ sơ → Bảo vệ nền → cấp đủ quyền, bật "Phát hiện té ngã", mục "SMS và cuộc gọi khẩn cấp qua SIM" bấm "Cho phép" (SMS, Điện thoại, Gọi điện).
6. Trên B: cho phép thông báo và "Thông báo toàn màn hình" (Android 14+: Cài đặt → Ứng dụng → SafeNet → Thông báo toàn màn hình).
7. Mở app A một lần khi có mạng để lưu danh sách người nhận và tên người gửi.

Ghi lại từng ca: đạt / không đạt, máy, phiên bản Android, ảnh chụp nếu lỗi.

## 1. SOS bấm tay, có mạng

1. A: giữ nút SOS 3 giây.
2. Mong đợi:
   - Trong vài giây C và B nhận SMS `[SafeNet] KHAN CAP: <ten> bam SOS luc HH:mm. Vi tri ...` (không dấu, có link Google Maps).
   - A tự gọi C (cuộc gọi tự cúp sau khoảng 1 phút nếu máy cho phép), rồi gọi người liên hệ tiếp theo, 2 vòng. Ai đã nghe ≥ 15 giây thì vòng 2 không gọi lại.
   - B: báo động đổ chuông lặp. Màn hình B tắt/khoá thì màn chi tiết SOS hiện đè màn khoá, không đòi vân tay.
3. B: bấm "Đã nhận, đang xử lý".
   - A ngừng gọi người tiếp theo (cuộc đang gọi vẫn chạy hết).
   - Màn SOS của A hiện "<tên B> đã nhận, đang xử lý".
4. A: bấm "Tôi đã an toàn".
   - Người đã nhận SMS cảnh báo nhận thêm `... da an toan, da tat bao dong luc HH:mm`.
5. B: mở lại chi tiết SOS, mục "Tin nhắn và cuộc gọi qua SIM" liệt kê đủ SMS/cuộc gọi (số bị che trừ 3 số cuối).
6. Ca phụ: vuốt tắt app ngay sau khi bấm SOS. Cần ít nhất 2 người liên hệ.
   - Bấm SOS, đợi SMS đầu đi (vài giây), rồi vuốt SafeNet khỏi đa nhiệm.
   - Thanh thông báo của A vẫn có thông báo "SOS" với nút "Tôi đã an toàn".
   - A vẫn gọi lần lượt người liên hệ, đủ 2 vòng. Không ai bị gọi 2 lần trong cùng một vòng.
   - Bấm "Tôi đã an toàn" trên thông báo: SOS kết thúc, người đã nhận SMS nhận SMS "đã an toàn", thông báo SOS biến mất.
   - Nếu A mất mạng lúc bấm nút đó, app tự mở để A kết thúc SOS trong app.
   - Lặp lại khi "Bảo vệ nền" đang tắt: kết quả phải giống hệt.

## 2. SOS bấm tay, mất mạng

1. A: tắt Wi-Fi và dữ liệu di động (giữ sóng điện thoại; không bật chế độ máy bay).
2. Bấm SOS.
   - A hiện "SOS đang chờ mạng", SMS và cuộc gọi vẫn đi ngay.
   - B (có mạng) nhận SMS nhưng chưa có push.
3. Đợi 2–3 phút, bật lại dữ liệu.
   - Trong khoảng 30 giây A tự gửi SOS lên server.
   - B nhận push, nội dung có "bấm SOS lúc HH:mm, gửi trễ do mất mạng".
   - Chi tiết SOS trên B ghi giờ bấm và giờ đến.
4. Ca phụ: mất mạng, bấm SOS, rồi bấm "Huỷ SOS (bấm nhầm)" trước khi có mạng. Mong đợi: không có SOS nào lên server; người đã nhận SMS nhận SMS "đã an toàn".
5. Ca phụ: mất mạng, bấm SOS, tắt hẳn app (vuốt khỏi đa nhiệm), bật mạng, mở lại app. Mong đợi: SOS vẫn được gửi (nếu chưa quá 1 giờ).

## 3. Vị trí

1. Ở trong nhà (GPS yếu), bấm SOS.
   - SMS đầu có thể ghi "Chua xac dinh duoc vi tri" hoặc vị trí cũ (có giờ đo).
2. Ra chỗ thoáng, đợi tối đa ~25 giây.
   - Người đã nhận SMS nhận thêm 1 SMS `Vi tri moi ...`.
   - Bản đồ trên B tự dời sang vị trí mới.

## 4. Té ngã

Thử mỗi ca dưới đây, mỗi lần thả máy xuống nệm/sofa thật mạnh:

| Ca | Trạng thái A |
| --- | --- |
| a | Màn hình khoá, tắt màn |
| b | Đang mở app khác (YouTube…) |
| c | Đã vuốt tắt SafeNet khỏi đa nhiệm |
| d | Đang bật khoá sinh trắc học của SafeNet |
| e | Thu hồi quyền "Hiển thị trên ứng dụng khác" |
| f | Thu hồi quyền "Gọi điện" |

1. Mong đợi: màn đếm ngược 30 giây hiện đè lên tất cả, không đòi vân tay, chuông kêu.
2. Giữ "Tôi ổn" 2 giây.
   - Không gửi gì.
   - Chạm nhẹ hay chạm nhầm thì không huỷ.
3. Thả lại, bấm "GỌI HỖ TRỢ NGAY".
   - SOS gửi ngay, SMS đi, A tự gọi C.
   - Màn ghi "SafeNet đang nhắn tin và gọi lần lượt…".
   - Không có 2 cuộc gọi chồng nhau.
   - Ca f (thiếu quyền gọi): màn mở trình gọi điện với số C.
4. Thả lại, để hết 30 giây.
   - SOS + SMS + gọi như mục 1.
   - Sau khi gọi xong, A hú còi, nháy đèn flash, đọc to "Tôi bị té và cần giúp đỡ… Xin gọi 115…" bằng giọng Việt, lặp lại.
   - Màn hiện nút 115/113/112 và "Tắt báo động"; bấm thì còi tắt, âm lượng trở lại như cũ.
   - Còi tự tắt sau 30 phút.
5. B bấm "Đã nhận" trong lúc A đang gọi vòng 1: A dừng gọi, còi không bật.

MIUI/HyperOS (Xiaomi ROM gốc): nếu màn đếm ngược hay báo động không hiện đè, bật thủ công "Hiển thị cửa sổ bật lên khi chạy nền", "Hiển thị trên màn hình khoá", "Tự khởi chạy", và tắt tối ưu pin cho SafeNet. ROM Pixel thường không cần.

## 5. Không có SMS

1. Thu hồi quyền SMS và Điện thoại của A (hoặc tháo SIM), giữ mạng.
2. Bấm SOS bằng tay.
   - B vẫn nhận push.
   - A không hú còi (SOS đã lên server).
   - Màn SOS của A hiện mục "Báo thêm cho người thân" với nút mở sẵn tin nhắn/gọi.
3. Tắt cả mạng và tháo SIM, bấm SOS.
   - Sau khoảng 15 giây A hú còi, vì không gửi được gì.
4. Cài đặt → "Còi báo động khi bấm SOS" bật.
   - SOS tay luôn hú còi.

## 6. Máy 2 SIM và SIM hết tiền

1. A có 2 SIM, SIM 1 hết tiền (hoặc tắt SIM 1 trong cài đặt), bấm SOS.
   - SMS lỗi ở SIM 1 được gửi lại bằng SIM 2.
   - Chi tiết SOS ghi đúng SIM đã dùng.
2. Chỉ 1 SIM hết tiền, B có app, bấm SOS.
   - B nhận push "SMS khẩn cấp không gửi được".
   - Bấm vào push thì mở chi tiết SOS.
3. SMS lỗi được thử lại khoảng mỗi 3 phút trong 1 giờ (protection service phải đang chạy).

## 7. Kiểm tra số dư

1. Bảo vệ nền → "Kiểm tra số dư ngay".
   - Hiện "Số dư đủ dùng" / "Số dư thấp…".
   - Nếu "Nhà mạng không trả lời rõ", đổi mã (Viettel/Vina/Mobi đều thử `*101#`).
2. Để qua 8:00 sáng hôm sau với protection đang chạy.
   - Server có 1 dòng `sim_balance_checks` cho hôm đó.
   - Nếu số dư < 10.000 đ thì người quản lý nhận `sim_balance_low`.
3. Tắt "Kiểm tra số dư SIM mỗi sáng": không còn kiểm tra.

## 8. Đo thời gian

Sau các ca trên, đối chiếu trong DB:

1. `sos_events.pressed_at`.
2. `sos_events.triggered_at`.
3. `notification_deliveries.sent_at`.
4. `notifications.received_at`: B đã nhận push. Cột này phải có giá trị cả khi B không mở app.
5. `sos_dispatches.attempted_at`.

## Báo lại

Gửi danh sách ca không đạt kèm:

- máy;
- Android/ROM;
- quyền đã cấp;
- log `adb logcat | grep -i -E "safenet|flutter"`. Không gửi nội dung USSD vì nó chứa số dư và số thuê bao.
