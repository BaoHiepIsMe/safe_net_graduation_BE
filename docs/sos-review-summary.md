# Tổng hợp: kiểm tra SOS, thu hồi quyền và cảnh báo đa kênh

Ngày: 2026-12-04. Kế hoạch chi tiết: [sos-multichannel-alerts-plan.md](sos-multichannel-alerts-plan.md).

## 1. Việc đã làm

### Thay đổi code (chưa commit)

| File | Nội dung |
| --- | --- |
| `src/modules/sos/sos.repository.ts` | Sửa lỗ hổng: `GET /sos/{id}` kiểm tra lại người nhận còn chung gia đình active, `accepted` với người gửi. |
| `src/modules/sos/sos.repository.spec.ts` | Test cho truy vấn quyền mới. |
| `test/sos.e2e-spec.ts` | 5 ca mất mạng rồi kết nối lại + 1 ca người bị xoá khỏi gia đình. |
| `test/locations.e2e-spec.ts` | Ca quản lý bị xoá khỏi gia đình mất quyền xem bản đồ, vị trí thành viên, lịch sử. |
| `docs/flutter-integration-contract.md` | Ghi hành vi mới của `GET /sos/{id}` sau khi bị xoá khỏi gia đình. |
| `docs/sos-multichannel-alerts-plan.md` | Kế hoạch cảnh báo đa kênh (mới). |

### Kết quả kiểm tra

- `lint:check`, `typecheck`, `build`: pass.
- Unit: 104 suites, 852 tests, pass.
- E2E: 15 suites, 124 tests, pass.
- Sau lần format cuối chỉ chạy lại lint và `test/sos.e2e-spec.ts` (15/15 pass).

## 2. Danh sách vấn đề

| # | Vấn đề | Mức | Trạng thái |
| --- | --- | --- | --- |
| V1 | Người bị xoá khỏi gia đình vẫn xem được tọa độ SOS qua `GET /sos/{id}` | Cao | **Đã sửa**, chưa commit |
| V2 | SOS bấm tay không có hàng đợi gửi lại bền; mất mạng thì báo lỗi, tắt app là mất | Cao | Kế hoạch giai đoạn 1 |
| V3 | SOS bấm tay chờ GPS 4 giây rồi gửi không vị trí; không dùng vị trí gần nhất đã biết | Cao | Kế hoạch giai đoạn 1 |
| V4 | Server không lưu lúc bấm; SOS tới trễ trông như vừa xảy ra | Trung bình | Kế hoạch giai đoạn 1 (`pressedAt`) |
| V5 | Không bổ sung được vị trí cho SOS đã gửi | Trung bình | Kế hoạch giai đoạn 1 |
| V6 | SOS tạo bù notification ở lần gửi lại không phát `sos.created` | Thấp | Kế hoạch giai đoạn 1 |
| V7 | FCM chỉ thử 2 lần, không có worker thử lại bền | Trung bình | Đã có trong technical-debt |
| V8 | Không đo được lúc máy người nhận nhận thông báo | Trung bình | Kế hoạch giai đoạn 5 |
| V9 | Thiếu báo động toàn màn hình khi khoá máy, chuông không kêu liên tục | Trung bình | Kế hoạch giai đoạn 2 |
| V10 | Chưa có SMS tới thành viên gia đình | Cao | Kế hoạch giai đoạn 3 |
| V11 | Chưa có cuộc gọi tới người liên hệ SOS | Cao | Kế hoạch giai đoạn 3 |
| V12 | Chưa xử lý SIM hết tiền | Trung bình | Kế hoạch giai đoạn 4 |
| V13 | Người bị xoá vẫn nhận `sos.resolved`/`sos.cancelled` (không có tọa độ) | Thấp | Chưa xếp lịch |
| V14 | Thông báo mất tín hiệu cũ của người bị xoá còn `latitude`/`longitude` | Thấp | Chưa xếp lịch |
| V15 | Cột `handled_by`/`handled_at` của SOS có nhưng chưa dùng | Thấp | Dùng cho nút "Đã nhận" ở giai đoạn 3 |

## 3. Hỏi đáp

### Q1. Bổ sung ca bấm SOS khi mất mạng rồi kết nối lại

Đã thêm 5 ca e2e, đều pass:

| Ca | Kết quả |
| --- | --- |
| Request chưa tới server, gửi lại khi có mạng | 1 SOS; mỗi người nhận đúng 1 notification, 1 `sos.created`, 1 FCM mỗi thiết bị. |
| Server đã lưu nhưng mất response, gửi lại 3 lần cùng key | Cùng `id`, giữ vị trí gốc, không báo thêm. |
| App tạo key mới khi SOS cũ còn active | `409 SOS_ALREADY_ACTIVE`. |
| Cùng key nhưng nội dung đã đổi | `409 SOS_IDEMPOTENCY_CONFLICT`. |
| Lần đầu lỗi khi lưu notification, gửi lại cùng key | Notification được tạo bù đúng 1 lần. |

### Q2. Thời điểm gửi lại

Backend không tự gửi lại. App phải có hàng đợi:

- Gửi lại ngay khi có mạng, khi mở app, khi khởi động app, và mỗi phút.
- Giữ nguyên `clientRequestId` và nội dung.
- Dừng khi `201` hoặc `409 SOS_ALREADY_ACTIVE`.
- Bỏ sau 1 giờ (giống SOS té ngã hiện nay).

SOS té ngã đã làm đúng như vậy. SOS bấm tay chưa có (V2).

### Q3. Cách tránh thông báo trùng

Đã có và đã test:

- Unique `(actor_user_id, client_request_id)` + advisory lock theo người gửi.
- Mỗi người chỉ có 1 SOS active.
- Unique notification theo `(người nhận, sos_event)`; unique delivery theo `(notification, thiết bị)`.
- `sos.created` chỉ phát khi SOS được tạo mới.
- Vị trí không nằm trong fingerprint, nên gửi lại với GPS mới không bị conflict.

Với SMS/gọi bằng SIM (kế hoạch): hàng đợi trên máy lưu kết quả từng số, chỉ gửi số chưa `sent`; server unique `(sos_event_id, channel, phone, round)`.

### Q4. Đo thời gian từ lúc gửi tới lúc người nhận nhận được

| Mốc | Hiện có | Kế hoạch |
| --- | --- | --- |
| Lúc bấm | Không. Chỉ ước lượng bằng `location.recordedAt`. | `pressed_at` |
| Server nhận | `sos_events.triggered_at` | — |
| FCM nhận push | `notification_deliveries.sent_at` | — |
| SMS/gọi | Không | `sos_dispatches.attempted_at` |
| Máy người nhận nhận | Không | `POST /notifications/{id}/received` -> `received_at` |

Truy vấn hiện dùng được:

```sql
SELECT e.triggered_at - e.location_recorded_at AS offline_delay,
       d.sent_at - e.triggered_at AS server_to_fcm, d.attempt_count, d.error_category
FROM sos_events e
JOIN notifications n ON n.related_table = 'sos_event' AND n.related_id = e.id
JOIN notification_deliveries d ON d.notification_id = n.id
WHERE e.id = '<sos_id>';
```

### Q5. Người đã bị thu hồi quyền có còn xem được vị trí không

- Vị trí thường (bản đồ, vị trí thành viên, lịch sử, realtime): không xem được. Server kiểm tra lại quyền từ DB mỗi lần. Đã thêm test.
- Chi tiết SOS: trước đây **vẫn xem được tọa độ** (V1). Đã sửa, nay trả `404`.
- Còn 2 điểm nhỏ: V13, V14.

### Q6. Khi té hoặc bấm SOS, gửi qua 3 kênh (thông báo nổi, SMS cho gia đình, gọi người cài ở màn SOS)

- Thông báo nổi: đã có phần cơ bản (channel `emergency` ưu tiên cao nhất, chuông báo thức, FCM ưu tiên cao). Thiếu báo động toàn màn hình khi khoá máy và chuông kêu liên tục (V9).
- SMS và gọi: chưa có (V10, V11). Dữ liệu cần dùng đã có: `profiles.phone`, `sos_contacts.phone` + `priority`.
- Té ngã đã tự gửi SOS sau 30 giây đếm ngược, nên dùng chung một luồng với SOS bấm tay.

### Q7. Mất mạng có lấy được vị trí không

Có. GPS đọc vệ tinh, không cần internet. Hạn chế:

- Chậm hơn vì không có dữ liệu hỗ trợ (A-GPS).
- Trong nhà, tầng hầm thường không bắt được.
- Server không có vị trí; chỉ SMS qua SIM đưa vị trí đi được ngay.

Kế hoạch: gửi ngay với vị trí gần nhất đã biết, lấy GPS mới song song, ghi tọa độ số trong SMS (đọc được kể cả khi người nhận không có mạng), không có vị trí vẫn gửi.

### Q8. Nhà cung cấp SMS và gọi

Chốt: SMS và gọi **bằng SIM của máy người bị nạn**. Không dùng nhà cung cấp.

### Q9. Brandname SMS cũng cần mạng đúng không

Đúng. Tin brandname do server gửi qua nhà cung cấp, nên máy nạn nhân phải có internet để SOS tới server. Đã chọn gửi bằng SIM nên không cần brandname. SMS qua SIM chỉ cần sóng điện thoại.

### Q10. Google Play

Chưa phát hành trên Google Play, nên dùng được quyền `SEND_SMS`, `CALL_PHONE`. Nếu sau này lên Play phải khai báo ngoại lệ, có thể bị từ chối. App cài ngoài Play trên Android 13+ có thể bị "cài đặt hạn chế" với một số quyền; phải thử trên máy thật.

### Q11. Chờ server bao lâu thì chuyển sang SIM

Chốt: không chờ. Có mạng hay không đều gửi qua SIM.

### Q12. Giới hạn số lần gửi

Chốt: chỉ gửi khi có SOS hoặc té ngã, không giới hạn theo ngày.

### Q13. Gọi mấy vòng

Chốt: 2 vòng qua danh sách người liên hệ theo `priority`.

Lưu ý: Android không cho app thường biết cuộc gọi đi đã được nghe hay chưa. Vì vậy thêm nút "Đã nhận, đang xử lý" cho người nhà; bấm thì máy nạn nhân dừng gọi. Dùng cột `handled_by` có sẵn.

### Q14. SIM hết tiền thì làm sao để thông báo

Phát hiện: Android báo SMS gửi lỗi, nhưng thường không nói rõ là do hết tiền. Cuộc gọi hết tiền không phân biệt được với không ai nghe.

Cách xử lý, thử lần lượt:

| Lớp | Nội dung | Trạng thái |
| --- | --- | --- |
| A | Máy 2 SIM: SIM 1 lỗi thì gửi bằng SIM 2 | Chốt |
| B | Có Wi-Fi/dữ liệu: push cho người nhà "SMS từ máy {tên} không gửi được, hãy đến vị trí được gửi ngay" | Chốt |
| C | Thử lại SMS định kỳ trong 1 giờ và khi trạng thái SIM thay đổi (ví dụ được nạp tiền từ xa) | Đề xuất |
| D | Kiểm tra số dư hằng ngày, báo trước khi thấp | Chốt |
| E | Nút gọi 112/113/115 kèm chữ lớn để đọc cho tổng đài | Chốt |
| F | Báo động tại chỗ: còi, đèn, giọng máy đọc vị trí ra loa | Chốt cho té ngã |
| G | Server gửi SMS dự phòng qua nhà cung cấp | Hoãn tới khi thương mại hoá |

### Q15. Dùng Gemini để đọc số dư SIM được không

Được, làm phương án dự phòng:

1. App gửi mã USSD theo nhà mạng, đọc chuỗi trả về bằng mẫu (regex) trước.
2. Không đọc được thì gửi lên backend; backend xoá số điện thoại trong chuỗi rồi gọi Gemini để lấy số dư.
3. Khoá API chỉ ở server.
4. Không chắc chắn thì báo "không kiểm tra được", không đoán.

Gemini chỉ đọc con số. So ngưỡng và gửi cảnh báo do code backend làm; Gemini không tự làm hành động nào. Gemini không giải quyết được: mã USSD khác nhau, nhà mạng chặn USSD, thuê bao trả sau hoặc gói SMS. Chuỗi số dư đi sang Google, cần ghi trong chính sách riêng tư.

### Q16. "Không còn gì khác" nghĩa là sao; gọi 115/113 thì tổng đài không biết ai gọi và ở đâu

"Không còn gì khác" là khi cùng lúc: không có internet, SIM không gửi được, không có SIM thứ hai. Khi đó không tin nào ra ngoài được, kể cả tới gia đình. Nhà mạng chỉ còn cho gọi số khẩn cấp.

Đúng là tổng đài không tự biết ai gọi và ở đâu. Chưa xác nhận được Việt Nam có tự gửi vị trí máy cho tổng đài khẩn cấp (AML) hay không. Người bất tỉnh cũng không gọi được. Vì vậy đây là nút tự chọn, kèm chữ lớn trên màn hình để đọc cho tổng đài: họ tên, số điện thoại, tọa độ, giờ đo.

### Q17. Không có mạng lẫn tiền thì điện thoại kêu to + tự gọi 115/113 kèm giọng máy đọc vị trí được không

- **Kêu to: được.** Còi qua luồng báo thức, âm lượng tối đa, kêu cả khi để im lặng, kèm đèn flash và rung.
- **Tự gọi 115/113: không được.** Android chỉ cho mở trình quay số với số điền sẵn; người dùng phải bấm.
- **Phát giọng máy vào cuộc gọi: không được.** Android không cho app đưa âm thanh vào cuộc gọi; phát ra loa thì bộ khử tiếng vọng lọc mất.
- Tự gọi khi té ngã bị phát hiện nhầm sẽ chiếm đường dây khẩn cấp và có thể bị phạt.
- Pixel, Samsung, Apple Watch làm được vì là tính năng hệ thống; app bên ngoài không dùng được.

Thay thế:

- Xen giữa tiếng còi, giọng máy đọc to ra loa: "Tôi bị té và cần giúp đỡ. Xin gọi 115. Vị trí của tôi: …".
- Màn khoá hiện chữ lớn "Người này cần cấp cứu – Gọi 115", tên, tọa độ, nút gọi 115 không cần mở khoá.
- Hướng dẫn người dùng bật Emergency SOS có sẵn của Android (bấm nút nguồn 5 lần).

## 4. Quyết định

### Đã chốt

| Mục | Quyết định |
| --- | --- |
| Đường SMS/gọi | SIM của máy nạn nhân |
| Khi nào dùng SIM | Luôn luôn |
| Phát hành | Chưa lên Google Play |
| Giới hạn | Chỉ khi SOS hoặc té ngã |
| Vòng gọi | 2 vòng |
| Máy 2 SIM | Thử SIM còn lại |
| Push khi SMS lỗi | "SMS từ máy {tên} không gửi được, hãy đến vị trí được gửi ngay" |
| Kiểm tra số dư | Mỗi sáng (mặc định 8:00) bằng USSD, regex trước, Gemini dự phòng chỉ để đọc số; không kiểm tra lúc SOS |
| Gọi khẩn cấp | Nút tự chọn kèm chữ để đọc cho tổng đài |
| Báo động tại chỗ khi té ngã | Bật khi hết 30 giây đếm ngược |
| Báo động to khi SOS bấm tay | Tắt mặc định; tự bật khi không còn kênh nào gửi được; đổi được trong cài đặt |
| Người liên hệ SOS | Nhận cả SMS lẫn cuộc gọi |
| Khi có SOS/té ngã | Gửi ngay, không kiểm tra số dư: SMS người liên hệ ưu tiên 1, gọi người đó (báo hiệu, khoảng 1 phút) đồng thời SMS những người còn lại, rồi gọi tiếp đủ 2 vòng |
| SMS cho gia đình | Tối đa 5 người, tuổi 18–60, người canManage nạn nhân trước |
| Ngưỡng cảnh báo số dư thấp | 10.000 đ; chỉ báo người quản lý (không có người quản lý thì báo chính người dùng) |
| Nội dung SMS | Không dấu, vừa 1 tin (mẫu ở mục 2.2 kế hoạch) |
| SMS dự phòng qua server | Hoãn tới khi thương mại hoá |

10.000 đ đủ cho khoảng 1 phút gọi (khoảng 2.000 đ) và tối đa khoảng 24 SMS (8 người × 3 tin, khoảng 350 đ/tin). Giá là ước lượng, tuỳ nhà mạng và gói cước.

### Giới hạn không vượt qua được

- iPhone không cho app tự gửi SMS hay tự gọi; người dùng phải bấm.
- Android không cho app thường biết cuộc gọi đi đã được nghe.
- App không tự gọi được số khẩn cấp, không đưa được giọng máy vào cuộc gọi.
- Không có sóng điện thoại thì SMS/gọi không đi được.

### Q18. Ngưỡng số dư, giới hạn người nhận SMS, nội dung SMS có dấu được không

- Không kiểm tra số dư lúc SOS. Có SOS hoặc té ngã là gửi ngay: SMS người liên hệ ưu tiên 1, gọi người đó (chỉ báo hiệu, khoảng 1 phút) đồng thời SMS những người còn lại (người liên hệ khác, tối đa 5 thành viên 18–60 tuổi), rồi gọi tiếp đủ 2 vòng; sau đó SMS cập nhật vị trí và SMS báo đã an toàn.
- Kiểm tra số dư mỗi sáng. Dưới 10.000 đ thì báo người quản lý; không có người quản lý thì báo chính người dùng. Thuê bao trả sau không kiểm tra.
- Có dấu được, nhưng mỗi tin chỉ 70 ký tự nên tin cảnh báo thành 2 tin, tốn gấp đôi. Chọn không dấu, vừa 1 tin. Mẫu ở mục 2.2 kế hoạch.

## 5. Thứ tự làm

| Giai đoạn | Nội dung | Giải quyết |
| --- | --- | --- |
| 0 | Commit phần đã sửa và test | V1 |
| 1 | Hàng đợi SOS bấm tay, vị trí gần nhất, `pressedAt`, bổ sung vị trí, `sos.created` khi tạo bù | V2–V6 |
| 2 | Báo động toàn màn hình cho người nhận, nút "Đã nhận" | V9 |
| 3 | SMS và gọi bằng SIM (Android), nhật ký `sos_dispatches`, iOS mở sẵn màn soạn tin | V10, V11, V15 |
| 4 | SIM hết tiền: SIM 2, push khi lỗi, thử lại, số dư, nút 115, báo động tại chỗ | V12 |
| 5 | Đo thời gian (`received_at`), kiểm thử máy thật, cập nhật tài liệu | V8 |

Giai đoạn 2 và 3 có thể làm song song.
