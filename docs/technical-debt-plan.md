# Kế hoạch xử lý nợ kỹ thuật (2026-12-05)

Nguồn: `docs/technical-debt.md` (26 mục). Số thứ tự theo bản dịch tiếng Việt của bảng đó.

## Phạm vi

- SafeNet là đồ án tốt nghiệp. Chỉ làm **Android + backend**.
- Không làm: iOS, phát hành Google Play, camera, xoá dữ liệu theo thời hạn trên server.
- Ưu tiên: chạy chắc và demo tốt. Việc chỉ cần cho sản phẩm thật xếp vào "Tuỳ chọn".

## Nguyên tắc cho người dùng

1. Việc gì tự động được thì không bắt người dùng làm.
2. Một sự cố chỉ một thông báo. Gửi lại thì thay thông báo cũ, không chồng thêm.
3. Chỉ hỏi người phải quyết định, và chỉ khi cần.
4. Lỗi hạ tầng hiện thành trạng thái dễ hiểu bằng tiếng Việt.
5. Với SOS và té ngã: thà gửi trùng còn hơn bỏ sót.

## Đối chiếu code (đã kiểm từng mục)

| Mục | Thực tế trong code | Ảnh hưởng tới kế hoạch |
| --- | --- | --- |
| 4 TURN | `calls.service.ts` đã cấp thông tin TURN ngắn hạn (HMAC theo `TURN_SECRET`, chuẩn coturn) | Chỉ còn dựng coturn và điền env |
| 1 FCM | `notification_deliveries` có `pending`, `attempt_count`, `last_attempt_at`. Gửi ngay tối đa 2 lần (`NOTIFICATION_DELIVERY_MAX_ATTEMPTS = 2`). Push chưa đặt `tag`/`collapseKey` | Chỉ thêm bộ quét gửi lại và đặt `tag` chống trùng |
| 14 Helmet | Chưa có Helmet. Swagger bật cả ở production (`main.ts`) | Thêm Helmet, tắt Swagger ở production |
| 18 cột `role` | Flutter không dùng. Trigger đăng ký (bản mới nhất ở `care_roles_and_scopes`) không ghi `role`. **Nhưng** `/sos/alert-targets` vẫn đọc `family_members.role` và trả trường `role` (`sos-alerts.repository.ts`, `sos.swagger.ts`) | Sửa chỗ này trước khi xoá cột |
| 13 socket | Xoá thành viên hoặc rời gia đình không phát sự kiện realtime nào. Room: `user:`, `family:`, `member:`, `chat:` | Làm như kế hoạch |
| 16 tuổi 18 | Đã có scheduler hằng ngày có advisory lock. Loại thông báo khai trong `NOTIFICATION_TYPES`; DB chỉ ràng buộc nguồn theo từng loại | Thêm 1 loại thông báo, có ràng buộc nguồn riêng |
| 21 SOS tay | Service bảo vệ đã khai `foregroundServiceType` có `phoneCall`. Hằng `sos_alerts.pending_manual` khai nhưng không dùng | Giao chuỗi cho service; xoá hằng thừa |
| 20 `endCall` | Gọi trong `CallPlacer.kt`. Quyền `endCall` đã báo qua `SimInfo.kt` | Thêm cờ "máy này không cúp được" |
| 22 kho job | `sqflite` đã có sẵn trong app (dùng cho bảo vệ nền) | Không thêm thư viện |
| 24 USSD | Server phân tích (regex, rồi Gemini). Thất bại **2 ngày liền** thì đã báo người quản lý (`SIM_BALANCE_FAILED_DAYS_ALERT = 2`) | Giữ cách báo này. Chỉ thêm lưu "hình dạng" tin để mở rộng regex |
| 25 chủ hộ dưới 18 | Truy vấn chỉ đọc trên DB: **0 gia đình** | Đóng mục, không cần code |
| 7 té ngã | Báo cáo té ngã có `outcome`: `confirmed_ok`, `sos_sent`, `sos_failed` | "Báo nhầm" thêm 1 trường vào báo cáo có sẵn |

## Thứ tự làm

| Đợt | Mục | Thời gian |
| --- | --- | --- |
| 1 – Sửa nhanh, an toàn | Xoá dữ liệu SOS khi đăng xuất, 14, 18, 13, 16, 26, 4, đóng 25 | **xong 05/12/2026**; 3 migration đã deploy |
| 2 – Cảnh báo chắc chắn tới nơi | 1, 22, 21, 20, 24, 5–6 (test máy thật) | **xong code 05/12/2026**; 2 migration đã deploy; chờ test máy thật |
| 3 – Khi còn thời gian | 7 (nút "Báo nhầm"), 17 | **mục 7 xong 05/12/2026**, migration đã deploy; mục 17 để lại |
| Tuỳ chọn – sản phẩm thật | 12, 8–10, 15 | chỉ khi cần |

---

## Đợt 1 – Sửa nhanh, an toàn

### Xoá dữ liệu SOS khi đăng xuất (lỗi mới, phát hiện khi xem mục 11)

- **Lỗi:** đăng xuất không xoá `sos_alerts.*` và `sos.queue`. Nếu người khác đăng nhập trên cùng máy rồi bấm SOS lúc mất mạng, SMS dùng danh sách người nhận cũ và đi tới người thân của tài khoản trước.
- **Sửa (Flutter):**
  - Khi đăng xuất, SOS **đã kết thúc** mà còn SMS "đã an toàn" chưa gửi thì gửi nốt trước.
  - SOS **còn đang mở** thì không gửi "đã an toàn": đăng xuất không có nghĩa là an toàn. Cuộc gọi dừng; SOS vẫn mở trên server cho người nhà xử lý.
  - Sau đó xoá job, danh sách người nhận, tên người gửi, hàng đợi báo cáo và hàng đợi SOS.
  - Giữ cài đặt còi và số dư, vì đó là cài đặt của máy.
- **Người dùng:** không thấy gì.
- **Test:** unit: đăng xuất rồi đăng nhập tài khoản khác, danh sách người nhận cũ không còn và không gửi SMS cho họ.

### Mục 14. Helmet và Swagger

- **Backend:**
  - Thêm `helmet` trong `main.ts`, tắt CSP (API chỉ trả JSON).
  - Chỉ dựng Swagger khi `NODE_ENV !== 'production'`, hoặc khi đặt `SWAGGER_ENABLED=true`.
- **Người dùng:** không thấy gì.
- **Test:** e2e có header `X-Content-Type-Options`. Swagger mở được ở dev, trả 404 ở production.

### Mục 18. Xoá cột `role` cũ

1. `sos-alerts.repository.ts`: bỏ `role` khỏi `select` và khỏi kết quả. Nếu cần nhãn quan hệ thì dùng `familyLabel`.
2. Bỏ `role` trong `sos.swagger.ts` và trong `flutter-integration-contract.md`. Flutter không đọc trường này nên không vỡ gì.
3. Migration mới: xoá check constraint cũ, rồi xoá `profiles.role` và `family_members.role`. Chạy `prisma:generate`.
4. Grep lại toàn bộ backend để chắc không còn chỗ nào đọc hay ghi `role`.

- **Người dùng:** không thấy gì.
- **Test:** spec migration, unit `sos-alerts`, toàn bộ e2e, đăng ký tài khoản mới trên DB.

### Mục 13. Đẩy socket ra khi bị xoá khỏi gia đình

- **Backend:**
  - Sau khi commit `removeMember` hoặc `leaveFamily`, gọi gateway.
  - Gateway lấy các socket của người đó (`fetchSockets()` trong room `user:{id}`), rồi `leave` các room `family:{id}` và `member:` thuộc gia đình đó.
  - Gửi `family.membership_revoked` `{ familyId }` vào `user:{id}`.
- **Flutter:** nhận sự kiện thì tải lại danh sách gia đình. Nếu đang mở màn của gia đình đó thì về trang chủ, kèm snackbar "Bạn không còn ở trong gia đình {tên}".
- **Người dùng:** người bị xoá thấy một dòng thông báo nhẹ. Người khác không thấy gì.
- **Test:** e2e realtime: sau khi xoá, sự kiện tiếp theo của gia đình không tới socket cũ.

### Mục 16. Báo trước khi thành viên đủ 18 tuổi

- **Backend:**
  - Thêm vào scheduler hằng ngày: tìm thành viên có sinh nhật 18 sau đúng 30 ngày, tính theo giờ Việt Nam.
  - Gửi thông báo loại mới `member_turning_18` cho người quản lý chăm sóc.
  - Chống trùng bằng `related_table = 'profile_birthday_18'` và `related_id` = người đó. Thêm ràng buộc nguồn trong migration.
- **Người dùng:**
  - Người quản lý nhận 1 thông báo, nói rõ điều gì thay đổi khi em đủ 18.
  - Em đó không nhận thông báo trước, để không có cảm giác bị theo dõi.
- **Test:** unit với ngày 29, 30, 31 trước sinh nhật, và người sinh 29/2.

### Mục 26. Sửa ngày sinh cần duyệt (đã duyệt)

- **Quy tắc:**
  - **Chưa ở gia đình nào:** sửa tự do.
  - **Ở trong gia đình, không đổi trạng thái dưới/trên 18:** sửa ngay.
  - **Ở trong gia đình, đổi trạng thái:** tạo yêu cầu chờ duyệt. Ngày sinh cũ vẫn có hiệu lực đến khi được duyệt. Người quản lý chăm sóc nhận thông báo và bấm "Đồng ý" hoặc "Từ chối".
  - **Người đó là quản lý duy nhất:** sửa ngay, báo các thành viên người lớn khác.
  - **Yêu cầu quá 7 ngày:** tự hết hạn.
- **Backend:**
  - Bảng `profile_change_requests`: mỗi người chỉ 1 yêu cầu đang mở (unique có điều kiện), bật RLS, revoke quyền client.
  - Endpoint gửi yêu cầu, duyệt và từ chối.
  - Thêm loại thông báo mới.
- **Flutter:**
  - Dưới ô ngày sinh hiện chú thích ngay khi chọn ngày sẽ cần duyệt.
  - Hồ sơ ghi "Đang chờ duyệt".
  - Thông báo có nút duyệt.
- **Test:** unit đủ 5 nhánh, e2e duyệt/từ chối, hai yêu cầu gửi cùng lúc.

### Mục 4. TURN

- Dựng coturn với `use-auth-secret` và `static-auth-secret` bằng `TURN_SECRET`. Mở 3478 UDP/TCP. Điền `TURN_URLS`.
- Sửa dòng trong `technical-debt.md`: "Đã cấp thông tin TURN; chỉ còn triển khai server".
- **Test:** gọi giữa 4G và Wi-Fi. Log ICE có candidate `relay` khi P2P không thông.

### Mục 25. Đóng mục

- DB hiện có 0 gia đình như vậy. Xoá dòng khỏi `technical-debt.md`.

---

## Đợt 2 – Cảnh báo chắc chắn tới nơi

**Kết quả (05/12/2026):**

- Code xong cả 6 mục. Migration `20261207090000_notification_delivery_retry` và `20261207100000_sim_balance_ussd_shape` đã deploy ngày 05/12/2026.
- Khác kế hoạch:
  - Mục 1: bỏ bước chờ 2 giờ. Lần gửi đầu cộng thử lại ngay đã tính 2 lần, nên 6 lần chỉ cần 30 giây, 2, 10, 30 phút (tổng khoảng 42 phút). Lý do bỏ qua ghi chi tiết: `stale_seen`, `stale_expired`, `stale_source_closed`. Tin nhắn đã thu hồi cũng bị bỏ qua.
  - Mục 1: chưa có test e2e FCM giả lỗi, và chưa có test 2 scheduler chạy cùng lúc trên DB thật. Phần nhận việc dựa vào `FOR UPDATE SKIP LOCKED` cộng thời hạn giữ việc 2 phút.
  - Mục 22: không thêm được `sqflite_common_ffi` (pub cache thiếu gói, không đổi `pubspec`). Test dùng kho giả trong bộ nhớ có cùng hành vi giao dịch; chưa có test chạy SQLite thật.
  - Mục 21: nếu service bị giết giữa chừng, một runner khác (app hoặc service) tiếp tục sau 3 phút không có nhịp, bỏ qua các cuộc gọi đã gọi.
  - Mục 20: ngoài `endCall` trả về `false`, máy còn bị coi là chặn khi 5 giây sau cuộc gọi vẫn chưa cúp.
  - Mục 5–6: đã có sẵn trạng thái "Đang kết nối lại…" 15 giây và ICE restart, nên không cần thêm. Hướng dẫn: `call-real-device-test-guide.md`, `phone-management-real-device-test-guide.md`, ca 1.6 trong `sos-real-device-test-guide.md`.

### Mục 1. Gửi lại push bền vững

- **Backend:**
  - Thêm cột `next_attempt_at` và index `(status, next_attempt_at)`.
  - Thêm `notification-retry-scheduler` quét mỗi 30 giây, nhận việc bằng `FOR UPDATE SKIP LOCKED`.
  - Backoff: 30 giây, 2 phút, 10 phút, 30 phút, 2 giờ. Tối đa 6 lần.
  - Bỏ qua (đánh `failed`, lý do `stale`) khi:
    - thông báo đã đọc, hoặc đã có `received_at`;
    - SOS hoặc té ngã đã kết thúc;
    - cuộc gọi đã hết giờ đổ chuông;
    - quá 24 giờ.
  - Mọi push đặt `android.notification.tag` / `collapseKey` bằng id thông báo.
- **Flutter:** khi tự hiện thông báo cho push chỉ có data (báo động), dùng id cố định suy từ id thông báo. Nhận lần hai thì thay thông báo cũ.
- **Người dùng:** không bao giờ thấy 2 thông báo cho một sự cố, hay chuông của cuộc gọi đã kết thúc.
- **Test:** unit backoff và các nhánh bỏ qua. e2e FCM giả lỗi rồi thành công. Hai scheduler chạy cùng lúc không gửi trùng.

### Mục 22. Kho job SOS sang SQLite

- **Flutter:**
  - Bảng `sos_alert_job` có 1 dòng và bảng `sos_alert_reports` mỗi lần gửi một dòng, trong DB SQLite sẵn có của bảo vệ nền.
  - Gửi lại SMS dùng câu lệnh có điều kiện trên `last_sms_retry_at`, nên app và service không thể cùng gửi lại một SMS.
  - Lần đầu chạy: chuyển dữ liệu từ SharedPreferences sang, rồi xoá khoá cũ và hằng `pending_manual` thừa.
- **Người dùng:** không thấy gì; hết SMS trùng.
- **Test:** hai dispatcher dùng chung một DB (`sqflite_common_ffi`) cùng `tick()`: mỗi SMS lỗi chỉ gửi lại 1 lần, không mất báo cáo nào.

### Mục 21. SOS bấm tay chạy trong foreground service

- **Flutter:**
  - SMS đầu tiên vẫn gửi ngay từ app.
  - Phần còn lại (SMS khác, các vòng gọi, còi) giao cho service bảo vệ qua lệnh. Nếu service chưa chạy thì khởi động ở chế độ ngắn (loại `phoneCall`), xong thì tự dừng.
- **Người dùng:** trong lúc SOS, thanh thông báo có "SafeNet đang báo cho người thân" với nút "Tôi đã an toàn". Xong thì tự biến mất.
- **Test:** bấm SOS rồi vuốt tắt app: các cuộc gọi vòng sau vẫn chạy. Thêm ca này vào hướng dẫn test máy thật.

### Mục 20. `endCall` bị chặn

- **Native (`CallPlacer.kt`):**
  - `endCall` trả về có thành công không.
  - Thất bại thì lưu cờ trên máy và các lần sau không thử nữa.
  - Không xin `READ_CALL_LOG`.
- **Người dùng:** máy không tự cúp được thì người nhận tự cúp. Không hiện cảnh báo.

### Mục 24. USSD

- **Backend:** khi không đọc được, lưu "hình dạng" tin (mọi chữ số thay bằng `#`, tối đa 160 ký tự). Định kỳ xem lại để thêm regex.
- Giữ cách đang có: thất bại 2 ngày liền thì báo người quản lý.
- **Người dùng:** không thay đổi.

### Mục 5–6. Test máy Android thật

- Viết 2 hướng dẫn kiểu `sos-real-device-test-guide.md`:
  - **WebRTC:**
    - 4G ↔ Wi-Fi, đổi mạng giữa cuộc gọi, tắt màn hình;
    - thu hồi quyền khi đang gọi;
    - có và không có TURN.
  - **Quản lý điện thoại:** khoá/mở, ACK, mất mạng rồi có lại, gỡ app.
- Nếu test thấy rớt cuộc gọi khi đổi mạng: thêm trạng thái "Đang kết nối lại…" tối đa 15 giây trước khi kết thúc.

---

## Đợt 3 – Khi còn thời gian

### Mục 7. Nút "Báo nhầm" sau khi giữ "Tôi ổn"

**Kết quả (05/12/2026):**

- Backend: cột `fall_events.false_alarm_reported_at` (migration `20261208090000_fall_event_false_alarm`, đã deploy 05/12/2026). Gửi lại báo cáo cũ (cùng `clientRequestId`) với `falseAlarm: true` thì ghi nhận 1 lần. Té ngã đã gửi SOS hoặc còn mở thì không ghi nhận được. Trả về `falseAlarm` trong mọi DTO té ngã.
- Flutter: bảng SQLite `fall_feedback` (DB v6) giữ lần "Tôi ổn" gần nhất. Màn kết thúc hỏi trong 10 phút sau "Tôi ổn", tối đa 1 lần mỗi ngày. Bấm thì báo cáo được xếp hàng lại có `falseAlarm`; service gửi ở nhịp phút kế tiếp.
- Chưa có test chạy SQL thật của bảng `fall_feedback` (giống mục 22). Màn lịch sử té ngã của người quản lý chưa hiện dòng "báo nhầm".

- **Flutter:** sau `confirmed_ok`, màn kết thúc hiện một dòng nhỏ "Đó là báo nhầm?". Bấm thì ghi nhận, bỏ qua cũng được. Không hiện quá 1 lần mỗi ngày.
- **Backend:** thêm trường tuỳ chọn `falseAlarm` vào báo cáo té ngã có sẵn.
- Số liệu dùng để chỉnh ngưỡng sau này. Không tự đặt ngưỡng mới khi chưa có dữ liệu.

### Mục 17. Đổi giao diện cho em 13–17 tuổi

**05/12/2026:** để lại theo quyết định của người dùng; chỉ làm khi hội đồng hoặc người dùng thử cần.

- Chỉ làm nếu hội đồng hoặc người dùng thử cần.
- Nếu làm: endpoint chỉ cho người quản lý chăm sóc và chỉ với thành viên 13–17 tuổi. Em đó nhận thông báo và có thể "Đề nghị đổi lại".

---

## Tuỳ chọn – chỉ cần cho sản phẩm thật

| Mục | Vì sao chưa cần | Nếu làm |
| --- | --- | --- |
| 12 Giám sát | Đồ án không có người vận hành 24/7 | Sentry cho backend, `/metrics` với độ trễ SOS→push và tỉ lệ FCM lỗi |
| 8–10 Scheduler | Advisory lock và ràng buộc unique đã chống chạy trùng; 1 instance là đủ | Gom 5 scheduler vào lớp chung có đo độ trễ; `pg-boss` khi chạy nhiều instance |
| 15 Thư viện | Không ảnh hưởng chức năng | Dependabot gom PR hằng tháng; không dùng `npm audit fix --force` |

## Ngoài phạm vi

| Mục | Lý do | Làm khi |
| --- | --- | --- |
| 11 Thời hạn lưu trên server | Đồ án, chưa có người dùng thật | Ra sản phẩm: vị trí 30 ngày, SOS 1 năm, thông báo 90 ngày, cuộc gọi 180 ngày, số dư 90 ngày; có người phụ trách pháp lý duyệt |
| 23 Quyền SMS trên Play | Chưa lên Play | Nộp Permissions Declaration; bị từ chối thì tách flavor `play`/`full` |
| 19 SMS phía server | Lợi ích chính là iOS; cần brandname và ngân sách | Gửi SMS brandname dự phòng nếu sau 60 giây chưa có SMS nào thành công |
| Xoá tài khoản trong app | Store bắt buộc, chưa lên store | Trước khi nộp store |
| 2, 3, AI té ngã qua camera | Camera hoãn lại | Mã hoá URL camera trước, rồi relay RTSP sang WebRTC kèm token ngắn hạn |
| iOS của mục 5–6 | Chưa làm iOS | Khi bắt đầu iOS |

Trên điện thoại, các giới hạn sẵn có vẫn giữ (SOS chờ mạng 1 giờ, vị trí 7 ngày…), vì chúng chống gửi SOS cũ thành báo động giả.

## Quyết định đã chốt

- Mục 26: dùng cơ chế duyệt.
- Camera: hoãn.
- Mục 11: không xoá dữ liệu trên server.
- iOS và Google Play: chưa làm.

Sau mỗi đợt: chạy đủ kiểm tra BE (lint, typecheck, unit, e2e, build) và FE (format, analyze, test, build APK). Cập nhật `technical-debt.md` và `flutter-integration-contract.md`.
