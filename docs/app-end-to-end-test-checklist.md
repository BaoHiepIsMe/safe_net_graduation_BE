# Danh sách test toàn bộ SafeNet (từ đầu đến cuối)

Dùng để thử toàn bộ app trên máy Android thật trước khi bảo vệ đồ án. Mỗi dòng: làm theo **Bước**, so với **Mong đợi**, đánh dấu `[x]` khi đạt. Ca không đạt thì ghi máy, Android/ROM, giờ, ảnh chụp và log `adb logcat | grep -i -E "safenet|flutter"`.

Các phần có hướng dẫn riêng chi tiết hơn:

- SOS, SMS/cuộc gọi qua SIM, té ngã, số dư: [sos-real-device-test-guide.md](sos-real-device-test-guide.md)
- Cuộc gọi thoại/video: [call-real-device-test-guide.md](call-real-device-test-guide.md)
- Quản lý điện thoại của trẻ: [phone-management-real-device-test-guide.md](phone-management-real-device-test-guide.md)

Ngoài phạm vi (không test): iOS, Google Play, camera (stream và AI té ngã từ camera), xoá dữ liệu theo thời hạn.

## 0. Chuẩn bị

- [ ] **0.1** Backend chạy bản mới, `npm run prisma:migrate:status` báo "Database schema is up to date!".
- [ ] **0.2** Swagger mở được ở `/api/docs` (chỉ khi không phải production).
- [ ] **0.3** Cài APK debug mới (`build/app/outputs/flutter-apk/app-debug.apk`) lên mọi máy.
- [ ] **0.4** Có đủ tài khoản, mỗi tài khoản một email riêng:
  - **M** – người quản lý (người lớn, tạo gia đình);
  - **A** – người lớn thứ hai;
  - **K** – trẻ 10–12 tuổi (giao diện trẻ em);
  - **T** – thiếu niên 13–17 tuổi, tốt nhất sắp đủ 18 trong 30 ngày;
  - **E** – người cao tuổi (người được chăm sóc);
  - **H** – người chăm sóc thuê (nếu thử phạm vi chăm sóc).
- [ ] **0.5** Ít nhất 2 máy Android thật có SIM, 1 số điện thoại thứ 3 không cài app (người liên hệ khẩn cấp).
- [ ] **0.6** MIUI/HyperOS: bật Tự khởi động, Hiển thị trên màn hình khoá, Cửa sổ bật lên khi chạy nền, tắt tối ưu pin cho SafeNet.

## 1. Mở app, đăng ký, đăng nhập

- [ ] **1.1** Mở app lần đầu → màn splash rồi màn giới thiệu (onboarding). Vuốt hết → tới đăng nhập.
- [ ] **1.2** Đăng ký M với email mới, nhập họ tên, ngày sinh → đăng nhập được, hồ sơ có đủ thông tin.
- [ ] **1.3** Đăng ký trùng email → báo lỗi tiếng Việt, không treo màn hình.
- [ ] **1.4** Đăng nhập sai mật khẩu → báo lỗi rõ ràng.
- [ ] **1.5** Quên mật khẩu → nhận email đặt lại, đặt mật khẩu mới, đăng nhập lại được.
- [ ] **1.6** Tắt mạng rồi đăng nhập → báo mất mạng, không văng app.
- [ ] **1.7** Đóng hẳn app rồi mở lại → vẫn đăng nhập, vào thẳng trang chủ.
- [ ] **1.8** Đăng ký K với ngày sinh dưới 13 tuổi → giao diện trẻ em (child home).

## 2. Gia đình và vai trò

- [ ] **2.1** M chưa có gia đình → trang chủ trống, có nút tạo/tham gia gia đình.
- [ ] **2.2** M tạo gia đình → M là người quản lý.
- [ ] **2.3** M mời A, K, T, E (theo cách mời trong "Thêm thành viên") → từng người nhận thông báo lời mời, chấp nhận được.
- [ ] **2.4** Người được mời từ chối → không vào gia đình, M thấy trạng thái tương ứng.
- [ ] **2.5** Danh sách thành viên hiện đúng vai trò (quản lý / người lớn / trẻ em / người cao tuổi).
- [ ] **2.6** Người chưa chấp nhận lời mời không xem được vị trí, SOS hay tin nhắn của gia đình.
- [ ] **2.7** M đánh dấu E là người được chăm sóc → E luôn hiện trên bản đồ gia đình, kể cả khi E tắt chia sẻ vị trí.
- [ ] **2.8** H (người chăm sóc thuê) chỉ thấy những người trong phạm vi được giao.
- [ ] **2.9** M xoá A khỏi gia đình → máy A nhận thông báo bị rời gia đình (`family.membership_revoked`), màn gia đình của A cập nhật ngay, A mất quyền xem dữ liệu gia đình.
- [ ] **2.10** Người lớn tự rời gia đình được; trẻ em không tự rời được.
- [ ] **2.11** Cài đặt gia đình: đổi tên gia đình → mọi thành viên thấy tên mới.

## 3. Hồ sơ và ngày sinh

- [ ] **3.1** Sửa họ tên, ảnh đại diện → lưu được, các thành viên khác thấy thay đổi.
- [ ] **3.2** Sửa ngày sinh nhưng không đổi nhóm tuổi (vẫn người lớn) → lưu ngay.
- [ ] **3.3** T sửa ngày sinh để thành người lớn → snackbar "Đã gửi ngày sinh mới cho người quản lý gia đình duyệt.", ngày sinh cũ giữ nguyên, có dòng "đang chờ duyệt".
- [ ] **3.4** M nhận thông báo yêu cầu sửa ngày sinh → mở màn yêu cầu → Duyệt → ngày sinh của T đổi, T nhận thông báo kết quả.
- [ ] **3.5** Lặp lại 3.3, M bấm Từ chối → ngày sinh giữ nguyên, T nhận thông báo từ chối.
- [ ] **3.6** Một người không ở gia đình nào đổi nhóm tuổi → áp dụng ngay.
- [ ] **3.7** T sắp đủ 18 tuổi trong 30 ngày → M nhận thông báo "sắp đủ 18 tuổi" (một lần). Vào đúng ngày sinh nhật 18 → T nhận lời chúc.

## 4. Vị trí và bản đồ gia đình

- [ ] **4.1** Cấp quyền vị trí "Luôn cho phép" → bản đồ gia đình hiện vị trí các thành viên đang chia sẻ.
- [ ] **4.2** Di chuyển 1–2 km với máy A → M thấy vị trí A cập nhật; xem được lịch sử di chuyển.
- [ ] **4.3** A tắt chia sẻ vị trí (toàn cục hoặc với gia đình) → M không còn thấy vị trí mới của A.
- [ ] **4.4** Màn "Ai đang xem vị trí của tôi" liệt kê đúng người.
- [ ] **4.5** Máy A tắt mạng 10–20 phút rồi bật lại → các điểm vị trí lưu trên máy được gửi bù, lịch sử không bị hổng.
- [ ] **4.6** Máy E tắt hẳn lâu (mất tín hiệu) → người quản lý nhận thông báo mất tín hiệu vị trí.

## 5. Vùng an toàn (geofence)

- [ ] **5.1** M tạo vùng an toàn (nhà, trường) và gán cho K.
- [ ] **5.2** K đi ra khỏi vùng → M nhận push và thông báo "rời vùng"; trong lịch sử vùng có sự kiện.
- [ ] **5.3** K quay vào vùng → thông báo "vào vùng".
- [ ] **5.4** Sửa và xoá vùng → không còn thông báo cho vùng đã xoá.

## 6. SOS (xem chi tiết ở hướng dẫn SOS)

- [ ] **6.1** Giữ nút SOS 3 giây khi có mạng → gia đình nhận báo động toàn màn hình, SMS và cuộc gọi qua SIM chạy (ca 1 trong hướng dẫn SOS).
- [ ] **6.2** Người nhận bấm "Đã nhận, đang xử lý" → máy gửi SOS ngừng gọi tiếp, hiện tên người đã nhận.
- [ ] **6.3** Bấm "Tôi đã an toàn" → SOS kết thúc, người nhận SMS nhận thêm SMS "đã an toàn".
- [ ] **6.4** SOS khi mất mạng (ca 2) → SMS đi ngay, SOS gửi bù khi có mạng, ghi "gửi trễ".
- [ ] **6.5** Bấm SOS rồi vuốt tắt app (ca 1.6) → các vòng gọi vẫn chạy; thông báo có nút "Tôi đã an toàn".
- [ ] **6.6** Máy 2 SIM, SIM hết tiền (ca 6) → gửi lại bằng SIM còn lại; người quản lý nhận "SMS khẩn cấp không gửi được".
- [ ] **6.7** Lịch sử SOS và chi tiết SOS hiện đủ SMS/cuộc gọi (số bị che).
- [ ] **6.8** Danh sách liên hệ khẩn cấp: thêm, sửa, xoá, đổi thứ tự.
- [ ] **6.9** Đăng xuất khi đang có SOS chưa kết thúc → không gửi SMS "an toàn"; dữ liệu SOS trên máy bị xoá.

## 7. Té ngã (phát hiện trên điện thoại)

- [ ] **7.1** Bật "Phát hiện té ngã" trong Bảo vệ nền, cấp đủ quyền.
- [ ] **7.2** Thả máy xuống nệm thật mạnh ở các trạng thái a–f (ca 4 hướng dẫn SOS) → màn đếm ngược 30 giây hiện đè, chuông kêu.
- [ ] **7.3** Giữ "Tôi ổn" 2 giây → màn "Đã huỷ cảnh báo", không gửi SOS.
- [ ] **7.4** Ngay sau 7.3, dưới thông điệp có dòng "Đó là báo nhầm?". Bấm → hiện "Cảm ơn bạn. SafeNet ghi nhận đây là báo nhầm.". Sau khoảng 1 phút, trong DB `fall_events.false_alarm_reported_at` có giá trị.
- [ ] **7.5** Té ngã lần hai cùng ngày, giữ "Tôi ổn" → **không** hiện "Đó là báo nhầm?" nữa.
- [ ] **7.6** Bỏ qua dòng "Đó là báo nhầm?", bấm Đóng → không ghi gì thêm.
- [ ] **7.7** Bấm "GỌI HỖ TRỢ NGAY" → SOS gửi ngay, gọi người liên hệ.
- [ ] **7.8** Để hết 30 giây → SOS, SMS, gọi, rồi còi và đọc to "Tôi bị té…"; nút 115/113/112, "Tắt báo động".
- [ ] **7.9** Té ngã của E (người được chăm sóc) mà SOS không gửi được → người quản lý nhận thông báo "té ngã" khẩn cấp.
- [ ] **7.10** Người quản lý mở lịch sử té ngã → đánh dấu "đã xử lý" hoặc "báo nhầm" (một lần).

## 8. Thông báo và push

- [ ] **8.1** Danh sách thông báo hiện đủ loại, số chưa đọc đúng; mở một thông báo → đánh dấu đã đọc.
- [ ] **8.2** Lọc theo loại (SOS, té ngã, vùng an toàn…) hoạt động.
- [ ] **8.3** Máy nhận tắt màn hình / vuốt tắt app → vẫn nhận push SOS, té ngã, tin nhắn, cuộc gọi đến.
- [ ] **8.4** Bấm vào push → mở đúng màn (chi tiết SOS, té ngã, cuộc trò chuyện, vùng, yêu cầu ngày sinh…).
- [ ] **8.5** Gửi lại push: tắt mạng máy nhận, tạo một sự kiện (ví dụ vùng an toàn), đợi 1–2 phút rồi bật mạng → push tới đúng **một** lần, không hiện 2 thông báo.
- [ ] **8.6** Tạo SOS, máy nhận tắt mạng, kết thúc SOS trước khi máy nhận có mạng → máy nhận không đổ chuông báo động cho SOS đã kết thúc.
- [ ] **8.7** Cài đặt thông báo: tắt push → không nhận push nữa (thông báo vẫn có trong danh sách).

## 9. Tin nhắn

- [ ] **9.1** Nhắn tin 1–1 giữa M và A → tin tới ngay, có trạng thái đã nhận/đã xem.
- [ ] **9.2** Tạo nhóm, thêm/bớt thành viên, đổi tên nhóm.
- [ ] **9.3** Thả cảm xúc (reaction) vào tin.
- [ ] **9.4** Thu hồi tin → bên kia thấy tin đã thu hồi; push của tin đó không còn hiện nội dung cũ.
- [ ] **9.5** Máy A tắt mạng, M gửi 10 tin, A bật mạng → A nhận đủ 10 tin đúng thứ tự (đồng bộ bù).
- [ ] **9.6** Push tin nhắn hiện tên người gửi và đoạn đầu nội dung; gom theo cuộc trò chuyện.

## 10. Cuộc gọi thoại/video (xem hướng dẫn cuộc gọi)

- [ ] **10.1** Gọi thoại và video giữa 2 máy ở các mạng khác nhau (ca 1).
- [ ] **10.2** Đổi mạng giữa cuộc gọi → "Đang kết nối lại…", nối lại trong 15 giây hoặc kết thúc "Mất kết nối" (ca 2).
- [ ] **10.3** Tắt màn hình, chạy nền, cảm biến tiệm cận (ca 3).
- [ ] **10.4** Từ chối, nhỡ (45 giây), huỷ, máy bận (ca 5).

## 11. Nhắc nhở

- [ ] **11.1** M tạo nhắc nhở uống thuốc cho E: một lần, hằng ngày, hằng tuần; chọn mức ưu tiên.
- [ ] **11.2** Đến giờ → E nhận thông báo; E bấm "Đã xong" → M thấy hoàn thành.
- [ ] **11.3** E không xác nhận trong 60 phút → nhắc nhở thành "bỏ lỡ", không xác nhận được nữa.
- [ ] **11.4** Xem lịch trong ngày (agenda) và lịch sử nhắc nhở.
- [ ] **11.5** H chỉ sửa/xoá được nhắc nhở của người trong phạm vi chăm sóc.

## 12. Báo cáo hằng ngày

- [ ] **12.1** Mở báo cáo hằng ngày của E → có số liệu của ngày (theo múi giờ của E).
- [ ] **12.2** Ngày không có dữ liệu → hiện trạng thái trống, không lỗi.

## 13. Quản lý điện thoại của trẻ (xem hướng dẫn riêng)

- [ ] **13.1** Khoá / mở khoá máy K từ máy M (ca 1).
- [ ] **13.2** Phát chuông, gửi cảnh báo (ca 2).
- [ ] **13.3** Thiếu quyền → báo lỗi đúng (ca 3).
- [ ] **13.4** Giờ ngủ, giới hạn thời gian, thời gian sử dụng hôm nay (ca 4).
- [ ] **13.5** Mất mạng rồi có lại, gỡ app (ca 5–6).

## 14. Bảo vệ nền và số dư SIM

- [ ] **14.1** Bảo vệ nền: bật/tắt, cấp quyền từng mục (vị trí nền, thông báo, trợ năng, truy cập dữ liệu sử dụng, SMS/Điện thoại).
- [ ] **14.2** Khởi động lại máy → bảo vệ nền tự chạy lại (nếu đã bật).
- [ ] **14.3** "Kiểm tra số dư ngay" → hiện kết quả; số dư dưới 10.000 đ → người quản lý nhận cảnh báo.
- [ ] **14.4** Nhà mạng trả lời lạ (không đọc được) 2 sáng liền → người quản lý nhận cảnh báo; trong DB `sim_balance_checks.ussd_shape` chỉ có `#` thay cho chữ số.
- [ ] **14.5** Nhật ký nền (Giới thiệu → Nhật ký nền) có các dòng ghi nhận.

## 15. Cài đặt và bảo mật

- [ ] **15.1** Khoá sinh trắc học: bật → mở app phải xác thực; màn đếm ngược té ngã và báo động SOS **không** đòi vân tay.
- [ ] **15.1a** Bật khoá: app bắt **tạo mã PIN 6 số trước** (nhập 2 lần), rồi mới hỏi vân tay. `123456`, `111111` bị từ chối ("quá dễ đoán"); nhập lại sai → "Mã PIN không khớp". Bấm quay lại ở màn tạo PIN → công tắc vẫn tắt.
- [ ] **15.1b** Mở app: huỷ hoặc quét sai vân tay → hiện bàn phím PIN; nhập đúng → vào app. Có nút "Dùng sinh trắc học" để thử lại vân tay.
- [ ] **15.1c** Xoá hết vân tay trong Cài đặt máy → mở app: hiện ngay bàn phím PIN, không hỏi vân tay.
- [ ] **15.1d** Nhập sai PIN 5 lần → "Thử lại sau 30 giây"; tắt hẳn app rồi mở lại vẫn phải chờ. Sai tiếp → chờ 1 phút, 2 phút… (tối đa 15 phút).
- [ ] **15.1e** Cài đặt → Sinh trắc học → "Đổi mã PIN": phải nhập PIN cũ đúng mới đặt PIN mới.
- [ ] **15.1f** Quên PIN: ở màn khoá bấm "Đăng xuất" → đăng nhập lại bằng mật khẩu → khoá đang tắt trên máy này; bật lại phải tạo PIN mới.
- [ ] **15.2** Giao diện sáng/tối/theo hệ thống.
- [ ] **15.3** Ngôn ngữ Việt/Anh: đổi → chữ trên các màn chính đổi theo.
- [ ] **15.4** Trung tâm trợ giúp, giới thiệu app mở được.
- [ ] **15.5** Đăng xuất → về màn đăng nhập; đăng nhập tài khoản khác trên cùng máy không thấy dữ liệu (SOS, hàng đợi, tin nhắn) của tài khoản cũ.

## 16. Giao diện trẻ em

- [ ] **16.1** K đăng nhập → màn trẻ em đơn giản, có nút SOS lớn.
- [ ] **16.2** K không vào được các phần quản lý gia đình, không tự rời gia đình.

## 17. Backend và dữ liệu (kiểm tra sau cùng)

- [ ] **17.1** Không có lỗi 5xx trong log backend suốt buổi test.
- [ ] **17.2** `notification_deliveries`: các dòng `failed` có lý do; không có dòng `pending` nào có `next_attempt_at` quá hạn lâu.
- [ ] **17.3** Log backend không chứa nội dung USSD, token FCM hay số điện thoại đầy đủ.
- [ ] **17.4** Đo thời gian SOS: `sos_events.pressed_at` → `notification_deliveries.sent_at` → `notifications.received_at` (mục 8 hướng dẫn SOS).

## Tổng kết

| Phần | Số ca | Đạt | Không đạt | Ghi chú |
| --- | --- | --- | --- | --- |
| 1. Đăng ký, đăng nhập | 8 | | | |
| 2. Gia đình | 11 | | | |
| 3. Hồ sơ, ngày sinh | 7 | | | |
| 4. Vị trí | 6 | | | |
| 5. Vùng an toàn | 4 | | | |
| 6. SOS | 9 | | | |
| 7. Té ngã | 10 | | | |
| 8. Thông báo, push | 7 | | | |
| 9. Tin nhắn | 6 | | | |
| 10. Cuộc gọi | 4 | | | |
| 11. Nhắc nhở | 5 | | | |
| 12. Báo cáo hằng ngày | 2 | | | |
| 13. Quản lý điện thoại | 5 | | | |
| 14. Bảo vệ nền, số dư | 5 | | | |
| 15. Cài đặt, bảo mật | 5 | | | |
| 16. Giao diện trẻ em | 2 | | | |
| 17. Backend, dữ liệu | 4 | | | |
