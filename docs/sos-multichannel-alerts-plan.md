# Kế hoạch: cảnh báo SOS / té ngã đa kênh

Ngày lập: 2026-12-03. Cập nhật: 2026-12-04 (đã chốt: SMS và gọi bằng SIM của máy).

## 0. Báo cáo hiện trạng

### 0.1 SOS khi mất mạng rồi kết nối lại

| Điểm | Hiện trạng |
| --- | --- |
| Chống trùng phía server | Đã có, có test e2e: unique `(actor_user_id, client_request_id)` + advisory lock, 1 SOS active mỗi người, unique notification theo `(recipient, sos_event)`, unique delivery theo `(notification, device)`. Gửi lại cùng key trả về cùng SOS, không báo lại. |
| Hàng đợi gửi lại – SOS té ngã | Có. `PendingSos` lưu xuống máy, thử lại mỗi phút, bỏ sau 1 giờ (`FallResponder.maxPendingAge`). |
| Hàng đợi gửi lại – SOS bấm tay | **Chưa có.** `SosCubit` chỉ giữ `clientRequestId` trong bộ nhớ. Mất mạng thì báo lỗi; tắt app là mất. |
| Thời điểm bấm | Server không lưu. `triggered_at` là lúc server nhận. |
| Đo thời gian | Có `triggered_at` và `notification_deliveries.sent_at`. Thiếu lúc bấm và lúc máy người nhận nhận được. |
| SOS tạo bù | Lần gửi lại tạo bù notification nhưng không phát `sos.created`. |
| Retry FCM | Chỉ thử ngay 2 lần, không có worker bền (đã ghi trong technical-debt). |

### 0.2 Người bị thu hồi quyền xem vị trí

- Vị trí thường (bản đồ, vị trí thành viên, lịch sử, realtime): kiểm tra quyền mới từ DB mỗi lần. Đúng.
- **Đã sửa (chưa commit):** `GET /sos/{id}` trước đây cho người đã bị xoá khỏi gia đình xem tọa độ SOS. Nay trả `404`.
- Còn tồn tại: người bị xoá vẫn nhận `sos.resolved`/`sos.cancelled` (không có tọa độ); thông báo mất tín hiệu cũ còn `latitude`/`longitude` trong `metadata`.

### 0.3 Ba kênh cảnh báo

| Kênh | Hiện trạng |
| --- | --- |
| 1. Thông báo nổi trong app | Đã có phần cơ bản: channel `emergency` `Importance.max`, chuông báo thức, FCM high priority, iOS `time-sensitive`. Chưa có báo động toàn màn hình khi khoá máy, chưa kêu liên tục. |
| 2. SMS tới thành viên gia đình | Chưa có. Có dữ liệu `profiles.phone`. |
| 3. Gọi người liên hệ SOS | Chưa có. Có dữ liệu `sos_contacts.phone` + `priority`. |

### 0.4 Vị trí khi mất mạng

GPS chạy không cần internet, nhưng chậm hơn và trong nhà thường không bắt được. Code hiện tại chờ GPS 4 giây rồi gửi không vị trí, không dùng vị trí gần nhất đã biết, không bổ sung được vị trí sau.

## 1. Mục tiêu

Khi bấm SOS hoặc té ngã (hết 30 giây đếm ngược), báo đồng thời:

1. Thông báo nổi trong app cho mọi thành viên gia đình (qua internet).
2. SMS **từ SIM của máy nạn nhân** tới số của mọi thành viên gia đình, kèm vị trí.
3. **Gọi từ SIM của máy nạn nhân** tới người liên hệ đã cài ở màn SOS, theo `priority`, 2 vòng.

Kênh 2 và 3 luôn chạy, có mạng hay không. Kênh 1 chạy khi máy có internet (ngay hoặc khi có lại).

## 2. Quyết định

### Đã chốt

| Mục | Quyết định |
| --- | --- |
| Đường gửi SMS/gọi | SIM của máy nạn nhân. Không dùng nhà cung cấp, không cần brandname. |
| Khi nào dùng SIM | Luôn luôn, có mạng hay không. |
| Phát hành | Chưa lên Google Play (cài APK), nên dùng được `SEND_SMS`, `CALL_PHONE`. Nếu sau này lên Play phải khai báo ngoại lệ. |
| Giới hạn | Chỉ gửi khi có SOS hoặc té ngã. Không có giới hạn số lần mỗi ngày. |
| Số vòng gọi | 2 vòng qua danh sách người liên hệ theo `priority`. |

### Chốt ngày 2026-12-04

- Báo động to khi SOS bấm tay: tắt mặc định, tự bật khi không còn kênh nào gửi được, đổi được trong cài đặt.
- Người liên hệ SOS nhận cả SMS lẫn cuộc gọi.
- Khi có SOS hoặc té ngã: gửi ngay, không kiểm tra số dư (mục 2.1).
- SMS cho gia đình: tối đa 5 người, tuổi 18–60 (mục 2.1).
- Kiểm tra số dư mỗi sáng; dưới 10.000 đ thì báo người quản lý (mục 2.1).
- Nội dung SMS không dấu theo mẫu ở mục 2.2.

### Mặc định khác

- Không chờ GPS: gửi ngay với vị trí gần nhất đã biết; có vị trí tốt hơn thì gửi thêm 1 SMS cập nhật.
- Không có vị trí vẫn gửi.

### 2.1 Thứ tự gửi và số dư

**Khi có SOS hoặc té ngã: gửi ngay, không kiểm tra số dư.**

1. SMS tới người liên hệ SOS ưu tiên 1.
2. Gọi người liên hệ SOS ưu tiên 1. Cuộc gọi chỉ để báo hiệu thêm; nghe máy thì giữ tối đa khoảng 1 phút. Cùng lúc, gửi SMS tới những người còn lại:
   - các người liên hệ SOS khác, theo `priority`;
   - tối đa 5 thành viên gia đình tuổi 18–60: người canManage nạn nhân trước, rồi theo thứ tự vào gia đình; người chưa có ngày sinh xếp sau. Người dưới 18 hoặc trên 60 không nhận SMS nhưng vẫn nhận thông báo trong app.
3. Gọi tiếp các người liên hệ SOS còn lại theo `priority`, đủ 2 vòng.
4. Có vị trí tốt hơn: SMS cập nhật vị trí (tối đa 1 lần mỗi người đã nhận SMS cảnh báo).
5. SOS được resolve/cancel: SMS báo đã an toàn, chỉ tới người đã nhận SMS cảnh báo.

Gửi lỗi thì xử lý theo mục 3 (SIM 2, push báo người nhà, thử lại).

**Kiểm tra số dư mỗi buổi sáng** (mặc định 8:00, đổi được), không kiểm tra lúc SOS:

- Đọc bằng USSD theo nhà mạng; regex trước, Gemini ở backend khi regex không đọc được (mục "Đọc số dư").
- Dưới **10.000 đ**: push `sim_balance_low` tới người quản lý (những người canManage người dùng này). Người dùng không có người quản lý nào thì báo chính họ. Nếu họ không nạp tiền, lúc SOS chỉ còn các lớp mất mạng/hết tiền ở mục 3 (báo động tại chỗ, nút gọi 112/113/115). Đã chốt.
- Không kiểm tra được 2 buổi sáng liền: báo người quản lý "không kiểm tra được số dư SIM của {tên}".
- Thuê bao trả sau (người dùng chọn trong cài đặt): không kiểm tra.

Vì sao 10.000 đ đủ (giá ước lượng, tuỳ nhà mạng và gói cước): 1 phút gọi khoảng 2.000 đ; mỗi SMS khoảng 350 đ; tối đa khoảng 8 người nhận (người liên hệ + 5 thành viên) × 3 tin (cảnh báo, cập nhật, an toàn) khoảng 8.400 đ. Cuộc gọi không ai nghe thường không tính tiền nên 2 vòng gọi không tốn thêm.

Backend: `GET /sos/alert-targets` trả danh sách đã sắp thứ tự, kèm vai trò và tuổi đã tính sẵn (không trả ngày sinh).

### 2.2 Mẫu SMS

Có dấu được (mã hoá UCS-2) nhưng mỗi tin chỉ 70 ký tự, nên tin cảnh báo thành 2 tin và tốn gấp đôi. Không dấu thì vừa 1 tin (160 ký tự). Chọn **không dấu**. Tên người được bỏ dấu và cắt còn tối đa 30 ký tự để luôn vừa 1 tin.

| Loại | Mẫu | Độ dài |
| --- | --- | --- |
| Té ngã | `[SafeNet] KHAN CAP: {ten} bi te nga luc {gio}. Vi tri {gio_do} (sai so {m}m): https://maps.google.com/?q={lat},{lng}` | 129/160 |
| SOS bấm tay | `[SafeNet] KHAN CAP: {ten} bam SOS luc {gio}. Vi tri {gio_do} (sai so {m}m): https://maps.google.com/?q={lat},{lng}` | 127/160 |
| Chưa có vị trí | `[SafeNet] KHAN CAP: {ten} bi te nga luc {gio}. Chua xac dinh duoc vi tri. Hay goi lai ngay.` | 101/160 |
| Cập nhật vị trí | `[SafeNet] Vi tri moi cua {ten} luc {gio_do} (sai so {m}m): https://maps.google.com/?q={lat},{lng}` | 109/160 |
| Đã an toàn | `[SafeNet] {ten} da an toan, da tat bao dong luc {gio}.` | 64/160 |

Độ dài tính với tên "Nguyen Van An" và tọa độ 5 chữ số thập phân (sai lệch khoảng 1 m). Tọa độ nằm trong link nên vẫn đọc được khi người nhận không có mạng để mở link.

### Giới hạn không vượt qua được

- **iOS không cho tự gửi SMS hay tự gọi.** Trên iPhone, app mở sẵn màn soạn SMS và nút gọi; người dùng phải bấm. Kênh 1 vẫn tự động.
- **Android không cho app thường biết cuộc gọi đi đã được nghe máy hay chưa.** Chỉ app gọi điện mặc định mới biết. Vì vậy "dừng khi có người nghe" phải dựa vào: người nhận bấm "Đã nhận" trong app, hoặc thời lượng cuộc gọi đủ dài (ước lượng, không chắc chắn).
- Không có sóng điện thoại thì kênh 2, 3 không đi được. SIM hết tiền: xem mục 3.
- App cài ngoài Play trên Android 13+ có thể bị "cài đặt hạn chế" với một số quyền. Phải thử trên máy thật.

## 3. Ca SIM hết tiền

### Phát hiện

- SMS: `SmsManager` trả kết quả gửi cho từng tin (`sentIntent`). Hết tiền thường ra lỗi chung (`RESULT_ERROR_GENERIC_FAILURE`), không nói rõ nguyên nhân. App biết **SMS thất bại**, không chắc **vì hết tiền**.
- Gọi: nhà mạng chặn hoặc phát lời báo "tài khoản không đủ". App không phân biệt được với cuộc gọi không ai nghe.
- Báo phát (`deliveryIntent`) chỉ có khi nhà mạng hỗ trợ; không dựa vào được.

### Cách xử lý theo lớp

| Lớp | Điều kiện | Làm gì |
| --- | --- | --- |
| A. Thử SIM thứ hai | Máy 2 SIM | SMS lỗi ở SIM 1 thì gửi lại qua SIM 2 (`SubscriptionManager`). Đã chốt. |
| B. Kênh 1 qua internet | Máy có Wi-Fi hoặc dữ liệu di động | Server gửi push như thường. Push ghi thêm: "SMS từ máy {tên} không gửi được, hãy đến vị trí được gửi ngay" và mở màn SOS có bản đồ. Đã chốt. |
| C. Thử lại SMS định kỳ | SMS lỗi | Trong 1 giờ, thử lại SMS các số chưa nhận mỗi vài phút và ngay khi trạng thái SIM thay đổi (ví dụ vừa được nạp tiền từ xa). |
| D. Báo trước số dư | Mỗi sáng | Xem mục "Đọc số dư" bên dưới. Đã chốt. |
| E. Gọi số khẩn cấp | Chỉ còn cách này | Xem mục "Gọi 112/113/115" bên dưới. |
| F. Server gửi SMS dự phòng | Máy có internet nhưng SIM lỗi | Server gửi SMS qua nhà cung cấp tới những số chưa nhận được. **Hoãn tới khi thương mại hoá.** |

### Đọc số dư (lớp D)

1. App gửi mã USSD theo nhà mạng người dùng chọn (`TelephonyManager.sendUssdRequest`), nhận chuỗi trả về.
2. Đọc bằng mẫu (regex) theo từng nhà mạng trước. Đọc được thì xong, không gọi AI.
3. Không đọc được thì gửi chuỗi lên backend. Backend xoá số điện thoại và mã thuê bao trong chuỗi, rồi gọi Gemini để trích `{ balance, currency, expiresAt, confidence }` theo schema cố định. Khoá API chỉ nằm ở server, không nằm trong app.
4. Backend kiểm tra kết quả (số hợp lệ, đơn vị VND, `confidence` đủ cao). Không đạt thì trả "không kiểm tra được".
5. Kiểm tra mỗi sáng. Số dư dưới 10.000 đ hoặc không kiểm tra được 2 buổi sáng liền: push cho người quản lý (người canManage người dùng); không có người quản lý thì báo chính người dùng. Backend thêm loại notification `sim_balance_low`.

Gemini chỉ trích con số từ chuỗi USSD. Việc so ngưỡng và gửi cảnh báo do code backend làm. Gemini không quyết định, không nạp tiền, không gửi tin, không làm hành động nào khác.

AI chỉ giải quyết phần đọc chuỗi. Nó không giải quyết được việc mã USSD khác nhau, nhà mạng chặn USSD, hay thuê bao trả sau và gói SMS không thể hiện qua số dư. Chuỗi gửi lên Gemini đi ra dịch vụ bên ngoài, phải ghi rõ trong chính sách riêng tư.

### Gọi 112/113/115 (lớp E)

"Chỉ còn cách này" nghĩa là: máy không có internet, SIM không gửi được SMS, không có SIM thứ hai. Khi đó không tin nào ra ngoài được, kể cả tới gia đình. Cuộc gọi khẩn cấp là đường duy nhất nhà mạng vẫn cho đi.

Hạn chế:

- Người dùng phải còn tỉnh để bấm và nói. Người bất tỉnh sau té ngã không dùng được.
- Tổng đài không tự biết người gọi là ai hay ở đâu. Tôi chưa xác nhận được Việt Nam có tự gửi vị trí máy cho tổng đài khẩn cấp (AML) hay không.

Vì vậy đây là nút tự chọn, không phải bước tự động. Màn SOS hiện:

- nút "Gọi 115 (cấp cứu)", "Gọi 113 (công an)", "Gọi 112 (cứu nạn)";
- chữ lớn để đọc cho tổng đài: họ tên, số điện thoại, tọa độ và giờ đo, địa chỉ gần nhất đã lưu (nếu có).

**Không làm được: app tự gọi 115/113 và phát giọng máy đọc vị trí vào cuộc gọi.**

- Android không cho app thường tự gọi số khẩn cấp. Lệnh gọi chỉ mở trình quay số với số điền sẵn; người dùng phải bấm. Chỉ app gọi điện mặc định hoặc tính năng hệ thống mới tự gọi được.
- Android không cho app đưa âm thanh vào cuộc gọi di động. Phát giọng máy ra loa ngoài để micro thu lại thì bộ khử tiếng vọng của máy sẽ lọc mất phần lớn.
- Báo động té ngã nhầm mà tự gọi 113/115 sẽ chiếm đường dây khẩn cấp và có thể bị xử phạt vì gọi quấy rối.
- Các tính năng làm được việc này (phát hiện tai nạn trên Pixel, Emergency SOS của Android/Samsung, phát hiện té ngã trên Apple Watch) là tính năng hệ thống, app bên thứ ba không gọi vào được.

### Báo động tại chỗ (lớp G)

Thay cho việc tự gọi 115, máy báo động để người xung quanh tới giúp:

1. Còi báo động to qua luồng âm thanh báo thức (`USAGE_ALARM`), đặt âm lượng tối đa, kêu cả khi máy để im lặng.
2. Nháy đèn flash và rung.
3. Xen giữa tiếng còi, giọng máy đọc to ra loa (TTS tiếng Việt, chạy offline nếu máy đã có gói giọng): "Tôi bị té và cần giúp đỡ. Xin gọi 115. Vị trí của tôi: vĩ độ ..., kinh độ ...".
4. Màn hình khoá hiện chữ lớn: "Người này cần cấp cứu. Gọi 115", kèm tên, tọa độ, giờ đo và nút gọi 115 (người đi đường bấm được mà không cần mở khoá).
5. Dừng khi: bấm "Tắt" trên máy, SOS được resolve/cancel, hoặc có người nhà bấm "Đã nhận" (khi có mạng). Để tiết kiệm pin: kêu theo chu kỳ, nghỉ xen kẽ.

Khi nào bật:

- Té ngã: bật ngay khi hết 30 giây đếm ngược, có mạng hay không.
- SOS bấm tay: tắt mặc định (người dùng có thể đang trốn hoặc bị đe doạ), tự bật khi rơi vào trường hợp "chỉ còn cách này"; người dùng đổi được trong cài đặt SOS. Đã chốt.

Hướng dẫn thêm: màn cài đặt SOS chỉ người dùng bật Emergency SOS có sẵn của Android (bấm nút nguồn 5 lần). Tính năng hệ thống này tự gọi được số khẩn cấp, nhưng SafeNet không kích hoạt nó thay người dùng được.

## 4. Luồng tổng thể

```
Bấm SOS / hết đếm ngược té ngã
  -> lấy vị trí gần nhất đã biết (ngay) + lấy GPS mới (song song)
  -> ghi SOS vào hàng đợi trên máy (clientRequestId, pressedAt)
  -> song song:
       [SIM]      gửi SMS tới thành viên + người liên hệ (từ danh sách cache trên máy)
                  lỗi SIM 1 -> thử SIM 2 -> ghi kết quả từng số
                  gọi người liên hệ theo priority, 2 vòng,
                  dừng khi SOS kết thúc hoặc có người bấm "Đã nhận"
       [Internet] POST /sos; thành công -> FCM + realtime (kênh 1)
                  mất mạng -> hàng đợi gửi lại khi có mạng (tối đa 1 giờ)
  -> có mạng: gửi kết quả SMS/gọi lên server (POST /sos/{id}/dispatches)
              SMS lỗi -> push báo người nhà "SMS không gửi được" (+ lớp C nếu bật)
  -> GPS mới tốt hơn: POST /sos/{id}/location + 1 SMS cập nhật
  -> người nhà bấm "Đã nhận, đang xử lý" -> server ghi handled_by -> máy nạn nhân dừng gọi
```

## 5. Các giai đoạn

### Giai đoạn 0 – Đã làm, chờ commit

- Sửa `SosRepository.findAuthorized`: người nhận phải còn chung gia đình active, `accepted`.
- Test e2e các ca mất mạng/gửi lại và thu hồi quyền; cập nhật contract.

### Giai đoạn 1 – Gửi lại và vị trí

Flutter:

1. SOS bấm tay dùng chung hàng đợi bền với SOS té ngã (`PendingSos`). Thử lại khi có mạng, khi mở app, mỗi phút; bỏ sau 1 giờ.
2. Dùng ngay vị trí gần nhất đã biết kèm giờ đo và sai số; song song lấy GPS mới.
3. Lưu `pressedAt` trong hàng đợi.

Backend:

4. `POST /sos` nhận `pressedAt` (tuỳ chọn, không ở tương lai, không quá cũ). Cột mới `sos_events.pressed_at`, không vào fingerprint. Trả ra trong DTO, realtime, `metadata`.
5. Thông báo ghi rõ khi SOS tới trễ ("bam luc 13:58").
6. `POST /sos/{id}/location`: actor bổ sung/thay vị trí cho SOS `active` khi có vị trí tốt hơn. Phát `sos.location_updated` cho người nhận còn quyền.
7. Phát `sos.created` cả khi notification được tạo bù ở lần gửi lại.

### Giai đoạn 2 – Kênh 1: báo động toàn màn hình

1. Backend: push `sos_alert`/`fall_detected` trên Android chuyển sang data-only để app tự vẽ. iOS giữ alert `time-sensitive`.
2. Flutter: thông báo `fullScreenIntent`, `category: alarm`, chuông lặp tới khi bấm xem; mở màn chi tiết SOS có bản đồ.
3. Đang mở app thì hiện màn báo động.
4. Kiểm tra quyền `USE_FULL_SCREEN_INTENT` (Android 14 cần người dùng cấp).
5. Nút "Đã nhận, đang xử lý" trên màn báo động (dùng ở giai đoạn 3).

### Giai đoạn 3 – Kênh 2, 3 bằng SIM (Android)

Backend:

1. `GET /sos/alert-targets`: danh sách của chính người dùng, đã sắp theo thứ tự ở mục 2.1: người liên hệ SOS `is_active` theo `priority`, rồi tối đa 5 thành viên `accepted` tuổi 18–60 có `profiles.phone` (canManage trước, bỏ trùng số, trừ chính mình). Không trả ngày sinh. App cache để dùng khi mất mạng; làm mới khi đổi gia đình/liên hệ và khi mở app.
2. Bảng `sos_dispatches` làm nhật ký kết quả do máy báo lên: `sos_event_id`, `channel` (`sms|call`), `phone`, `target_user_id`/`sos_contact_id`, `sim_slot`, `status` (`sent|failed|called|call_short`), `error_category`, `attempted_at`. Unique `(sos_event_id, channel, phone, round)`. RLS bật, revoke như bảng khác.
3. `POST /sos/{id}/dispatches`: actor báo kết quả, idempotent. Server chỉ nhận số nằm trong danh sách `alert-targets` hiện tại.
4. SMS lỗi tới một thành viên: tạo push cho người đó (và người quản lý) "SMS khong gui duoc tu may ...".
5. `POST /sos/{id}/acknowledge`: người nhận còn quyền bấm "Đã nhận". Ghi `handled_by`, `handled_at` (cột đã có, chưa dùng). Phát `sos.acknowledged` cho actor và người nhận.
6. `GET /sos/{id}/dispatches`: trạng thái cho actor và người nhận còn quyền; che bớt số điện thoại với người không phải actor.

Flutter (Android):

7. Xin `SEND_SMS`, `CALL_PHONE`, `READ_PHONE_STATE` ở màn cài đặt SOS, không xin lúc khẩn cấp. Thiếu quyền thì báo rõ kênh nào sẽ không chạy.
8. Gửi ngay theo thứ tự mục 2.1, không kiểm tra số dư. SMS theo mẫu mục 2.2 (`SmsManager`). Nghe `sentIntent`; lỗi thì thử SIM còn lại. Gửi SMS "đã an toàn" khi SOS kết thúc.
9. Gọi lần lượt theo `priority`, 2 vòng (`ACTION_CALL`). Chờ cuộc gọi kết thúc (`READ_PHONE_STATE`) rồi gọi người tiếp. Dừng khi SOS hết `active` hoặc nhận `sos.acknowledged`. Cuộc gọi chỉ để báo hiệu: thử tự cúp sau khoảng 1 phút (`TelecomManager.endCall`, quyền `ANSWER_PHONE_CALLS`; API này đã deprecated từ Android 10, phải thử trên máy thật). Không cúp được thì người nghe tự cúp (đã chốt: người được gọi nghe máy sẽ tự cúp).
10. GPS mới tốt hơn tới: gửi 1 SMS cập nhật vị trí (tối đa 1 lần).
11. Ghi kết quả vào hàng đợi, gửi lên server khi có mạng.

Flutter (iOS):

12. Màn SOS hiện nút "Nhắn tin cho gia đình" (màn soạn SMS điền sẵn số và nội dung) và nút gọi từng người liên hệ.

### Giai đoạn 4 – SIM hết tiền

1. Thử SIM thứ hai (đã làm trong giai đoạn 3).
2. Push "SMS từ máy {tên} không gửi được, hãy đến vị trí được gửi ngay" (đã làm trong giai đoạn 3).
3. Thử lại SMS định kỳ trong 1 giờ và khi trạng thái SIM thay đổi.
4. Nút gọi 112/113/115 kèm chữ lớn để đọc cho tổng đài (tên, số, tọa độ, giờ đo).
4b. Báo động tại chỗ: còi to, đèn flash, giọng máy đọc vị trí ra loa, màn khoá hiện "Gọi 115". Bật khi té ngã; SOS bấm tay theo cài đặt.
5. Kiểm tra số dư mỗi sáng (mặc định 8:00), báo người quản lý khi dưới 10.000 đ: USSD theo nhà mạng, regex trước, Gemini ở backend khi regex không đọc được. Backend: endpoint đọc số dư, env `GEMINI_API_KEY` (tuỳ chọn, thiếu thì chỉ dùng regex), notification `sim_balance_low`.
6. Hoãn tới khi thương mại hoá: server gửi SMS dự phòng qua nhà cung cấp.

### Giai đoạn 5 – Đo thời gian và kiểm thử

1. Mốc: `pressed_at` -> `triggered_at` -> `notification_deliveries.sent_at` -> lúc máy người nhận nhận; SMS/gọi: `sos_dispatches.attempted_at`.
2. `POST /notifications/{id}/received`: app người nhận báo lúc nhận được (lần đầu, idempotent). Lưu `received_at`.
3. Test unit + e2e: có mạng, mất mạng, gửi lại, SMS lỗi, SIM 2, acknowledge giữa lúc gọi, SOS kết thúc giữa chừng, thu hồi quyền, số lạ trong `dispatches`.
4. Thử thật: máy bay + chỉ sóng di động; SIM hết tiền; máy 2 SIM; trong nhà; iOS; Android 13, 14, 15.
5. Cập nhật `flutter-integration-contract.md`, `technical-debt.md`.

### Tiến độ (2026-12-05)

Đã code xong, chưa commit, còn chờ thử trên máy thật:

- Backend: giai đoạn 1, 2, 3 (trừ mục 4: SMS lỗi chỉ báo cho chính người nhận, không báo người quản lý), 4 (mục 5) và 5 (mục 1, 2). Unit + e2e đã chạy.
- Flutter giai đoạn 1: SOS bấm tay giữ trong hàng đợi riêng trên máy (`SharedPreferences`, không dùng chung `PendingSos` vì bảng đó chỉ service nền ghi). Thử lại mỗi 30 giây và khi mở app, bỏ sau 1 giờ. Gửi ngay vị trí OS đã có (≤ 10 phút), rồi lấy GPS mới; tốt hơn thì `POST /sos/{id}/location` và 1 SMS vị trí. Té ngã gửi `pressedAt`.
- Flutter giai đoạn 2: push data-only vẽ thành báo động toàn màn hình (chuông lặp, tự tắt sau 15 phút), mở chi tiết SOS đè màn khoá, bỏ qua khoá sinh trắc học khi mở từ báo động. Màn chi tiết: giờ bấm/gửi trễ, nút "Đã nhận, đang xử lý", danh sách SMS/cuộc gọi, tự cập nhật theo realtime. Đang mở app thì tự mở chi tiết.
- Flutter giai đoạn 3: `SosAlertDispatcher` (SMS → gọi 2 vòng, SIM 2, dừng khi có người nhận/SOS kết thúc, SMS "đã an toàn", báo kết quả lên server). Xin quyền ở màn SOS và màn Bảo vệ nền. iOS: nút mở sẵn tin nhắn/cuộc gọi từng người.
- Flutter giai đoạn 4: còi + đèn + giọng đọc (té ngã luôn bật sau khi gọi xong; SOS tay chỉ khi không gửi được gì, hoặc khi bật trong cài đặt), nút 115/113/112, "Tắt báo động", thử lại SMS lỗi mỗi 3 phút trong 1 giờ, kiểm tra số dư USSD mỗi sáng sau 8:00 (mặc định `*101#`, tắt được, nút "Kiểm tra số dư ngay").
- Flutter giai đoạn 5: máy người nhận gọi `POST /notifications/{id}/received` cho push SOS/té ngã.
- Chưa làm: thử lại SMS khi trạng thái SIM đổi (chỉ thử theo giờ); giai đoạn 4 mục 6 (hoãn).

## 6. Chống trùng

| Tình huống | Cách chặn |
| --- | --- |
| Gửi lại `POST /sos` nhiều lần | `clientRequestId` cố định. |
| SMS gửi lại khi app khởi động lại giữa chừng | Hàng đợi trên máy lưu kết quả từng số; chỉ gửi số chưa `sent`. |
| Một số vừa là thành viên vừa là người liên hệ | Bỏ trùng theo số đã chuẩn hoá cho SMS; vẫn gọi. |
| Báo kết quả lên server nhiều lần | Unique `(sos_event_id, channel, phone, round)`. |
| SOS đã kết thúc hoặc đã có người nhận | Máy kiểm tra trước mỗi cuộc gọi tiếp theo. |

## 7. Rủi ro

- Không biết chắc cuộc gọi được nghe: dựa vào nút "Đã nhận".
- Người bị té bất tỉnh: người nghe máy chỉ nghe im lặng. SMS gửi trước để giải thích.
- SMS chứa tọa độ gửi tới số điện thoại: chỉ thành viên gia đình và người người dùng tự chọn. Ghi rõ trong màn cài đặt SOS.
- Đọc số dư qua USSD dễ hỏng theo nhà mạng.
- Nếu sau này lên Google Play phải khai báo ngoại lệ cho `SEND_SMS`/`CALL_PHONE`, có thể bị từ chối.

## 7b. Rủi ro đã làm rõ (2026-12-04)

### Màn "Tôi ổn" phải hiện đè toàn màn hình

Đã chốt (2026-12-04): khi té, màn đếm ngược hiện **nguyên màn hình**, đè lên màn khoá và lên app khác. Không phải thông báo nhỏ rồi vào app mới thấy. Giao diện theo mẫu người dùng gửi: icon cảnh báo đỏ, "CẢNH BÁO KHẨN CẤP", "Phát hiện té ngã", ô đếm ngược số giây, dòng giải thích, nút xanh "TÔI ỔN", nút đỏ "GỌI HỖ TRỢ NGAY", chân trang "SafeNet đang bảo vệ bạn".

Nguyên nhân hiện chỉ thấy trong app:

- Thông báo đếm ngược (`FallAlertNotificationDataSource.showCountdown`) có `fullScreenIntent` nhưng không có nút. Nút "Tôi ổn" chỉ có trên thông báo của foreground service, mà kênh đó độ ưu tiên `LOW`, nằm khuất trong ngăn thông báo.
- `MainActivity` chỉ bật hiện trên màn khoá trong lúc gọi điện (`safe_net/call_window`). Khi té, app mở sau màn khoá.
- Máy đang mở app khác: Android chỉ hiện `fullScreenIntent` thành thông báo nổi nhỏ. Service chưa tự mở app lên trước (`launchApp` chưa dùng).

Đã làm (giai đoạn 1b, app Flutter, 2026-12-04, chưa commit, chưa thử trên máy thật):

1. Service gọi `FlutterForegroundTask.wakeUpScreen()` rồi `launchApp()` khi bắt đầu đếm ngược (`ForegroundTaskDataSource.bringAppToFront`). `launchApp` chỉ chạy khi có quyền "Hiển thị trên ứng dụng khác"; thiếu quyền thì còn `fullScreenIntent`.
2. `FallCountdownScreen` bật hiện trên màn khoá + bật màn hình khi đang đếm, tắt khi xong (kênh mới `safe_net/emergency`, `setFallOverLockScreen`). `MainActivity` giữ riêng cờ cuộc gọi và cờ té ngã, hiện khi một trong hai bật.
3. Khoá sinh trắc học của SafeNet (`AppLockGate`) không che màn đếm ngược. App vẫn khoá; màn khoá và lời nhắc vân tay chỉ hiện khi rời màn đếm ngược.
4. Giao diện theo mẫu, chữ đã sửa: "SafeNet sẽ gửi SOS cho gia đình", tên SafeNet, số giây lấy từ `FallResponder.countdown` (30 giây).
5. "TÔI ỔN" phải nhấn giữ 2 giây (`HoldToConfirmButton`, có thanh tiến trình, buông sớm thì làm lại). TalkBack: nhấn đúp giữ.
6. "GỌI HỖ TRỢ NGAY": gửi SOS ngay (lệnh `fallSendNow` tới service, nội dung "Phát hiện té ngã — cần hỗ trợ"), rồi gọi người liên hệ khẩn cấp ưu tiên cao nhất đang bật. Có quyền `CALL_PHONE` thì gọi thẳng (màn cuộc gọi hiện trên màn khoá); thiếu quyền thì mở trình gọi điện có sẵn số. Gửi SOS lỗi vẫn gọi.
7. Người liên hệ ưu tiên được lưu trên máy mỗi khi tải danh bạ thành công (và lúc đăng nhập), nên gọi được khi mất mạng. Xoá khi đăng xuất.
8. Màn cài đặt bảo vệ: thẻ "Hiển thị trên ứng dụng khác" ghi rõ dùng cho màn "Tôi ổn"; thẻ mới "Gọi điện khẩn cấp" xin `CALL_PHONE`.

Còn phải thử trên máy thật: máy khoá + tắt màn hình; đang dùng app khác; app đã bị vuốt tắt (chỉ service còn chạy); có và không có quyền `SYSTEM_ALERT_WINDOW`, `CALL_PHONE`. ROM gốc MIUI/HyperOS có thêm quyền riêng "Hiển thị cửa sổ bật lên khi chạy nền"; máy thử hiện dùng ROM Pixel nên không kiểm được điểm này.

### Danh sách số điện thoại lưu trên máy

- Người liên hệ SOS và danh sách thành viên đều nằm ở server. Máy giữ bản sao (người liên hệ ưu tiên đã lưu từ giai đoạn 1b), có thể cũ khi máy mất mạng lâu.
- Đã chốt (2026-12-04): chấp nhận gửi theo bản sao cũ, kể cả tới người vừa bị xoá. Không thêm sự kiện `family.members_changed`. Chỉ làm mới bản sao khi mở app và khi có mạng (giai đoạn 3, mục 1).

### Dịch vụ chạy nền

Đã có sẵn: phát hiện té ngã chạy trong 1 foreground service (`flutter_foreground_task`) loại `location|health`, có xin bỏ tối ưu pin. Chuỗi SMS/gọi chạy trong service này:

- Gửi SMS không cần thêm loại service.
- Cuộc gọi di động do trình gọi điện của máy chạy, không phải app, nên không cần loại `phoneCall`. Loại `phoneCall` chỉ dành cho cuộc gọi trong app.
- Máy thử (Xiaomi chạy ROM Pixel) không tự tắt app. Máy chạy ROM gốc của hãng (MIUI/HyperOS, ColorOS, One UI) chưa thử.
- Còn phải thử: mở cuộc gọi từ nền khi máy khoá (quyền `SYSTEM_ALERT_WINDOW` ở trên giúp phần này).

### Báo nhầm

- Bấm "Tôi ổn" trong 30 giây thì không gửi gì. Báo nhầm chỉ xảy ra khi không ai bấm kịp, ví dụ máy rơi khi không cầm, máy trong túi, hoặc người dùng không thấy màn đếm ngược. Màn đè toàn màn hình ở trên giảm được trường hợp cuối.
- Chọn: báo nhầm còn hơn bỏ sót.
- Số SMS cảnh báo: 1 người liên hệ SOS + 5 thành viên = 6 tin. Người liên hệ trùng thành viên chỉ tính 1. Hiện backend không giới hạn số người liên hệ SOS.

## 8. Thứ tự đề xuất

1. Giai đoạn 0 (commit).
2. Giai đoạn 1 và 1b (màn "Tôi ổn" đè toàn màn hình, xem mục 7b).
3. Giai đoạn 2 và 3 (có thể song song: 2 chủ yếu là thông báo, 3 là SIM).
4. Giai đoạn 4.
5. Giai đoạn 5 xuyên suốt.
