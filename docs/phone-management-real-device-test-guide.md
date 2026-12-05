# Thử quản lý điện thoại của trẻ trên máy thật

Cần: 2 máy Android có SafeNet. P = máy phụ huynh (người quản lý gia đình). K = máy của trẻ (thành viên dưới 18 tuổi, có ngày sinh trong hồ sơ).

Chuẩn bị:

1. Backend chạy bản mới.
2. Cài APK debug mới lên P và K. Đăng nhập K bằng tài khoản của trẻ, P bằng tài khoản phụ huynh, cùng một gia đình.
3. Trên K: Hồ sơ → Bảo vệ nền → cấp đủ quyền:
   - "Hiển thị trên ứng dụng khác";
   - "Trợ năng" (bật dịch vụ SafeNet);
   - "Truy cập dữ liệu sử dụng";
   - "Tự khởi động" (MIUI/HyperOS) và tắt tối ưu pin;
   - Thông báo.
4. Mở app K một lần khi có mạng để đăng ký thiết bị.
5. Trên P: mở "Quản lý điện thoại trẻ em", chọn trẻ. Máy K hiện trong danh sách, không ghi "Ngoại tuyến".

Ghi lại từng ca: đạt / không đạt, máy, Android/ROM, thời gian từ lúc bấm trên P tới lúc K thực hiện, ảnh chụp nếu lỗi.

## 1. Khoá và mở khoá

1. P: bấm "Khóa thiết bị", xác nhận "Khóa máy của bé?".
   - Trong vài giây màn khoá của SafeNet hiện đè trên K, kể cả khi K đang mở app khác hay tắt màn hình.
   - Nút Back, Home, đa nhiệm trên K không thoát được màn khoá.
   - Màn khoá có 3 nút "Điện thoại", "Tin nhắn", "SOS"; cả 3 đều dùng được.
   - P hiện "Máy của bé đã khoá." và lệnh có trong "Lịch sử lệnh đã gửi".
2. Khởi động lại K.
   - Sau khi mở màn hình Android, màn khoá của SafeNet hiện lại.
3. P: bấm "Mở khóa", xác nhận.
   - Màn khoá trên K biến mất.
   - P hiện "Máy của bé đã mở khoá.".
4. Ca phụ: K đang trong giờ ngủ (mục 4) và P bấm "Mở khóa". Mong đợi: K mở khoá. Giờ ngủ không khoá lại trong khoảng ngủ đó.

## 2. Phát chuông và cảnh báo

1. P: bấm "Phát chuông từ xa".
   - K đổ chuông to kể cả khi đang để im lặng.
   - Chuông tự tắt sau 30 giây.
   - P hiện "Máy của bé đang đổ chuông.".
2. P: "Gửi cảnh báo" với một câu ngắn.
   - K hiện thông báo với đúng câu đó.
   - P hiện "Máy của bé đã hiện cảnh báo.".
3. Tắt thông báo của SafeNet trên K, gửi cảnh báo lại.
   - P hiện "Máy của bé đang tắt thông báo, nên không hiện được cảnh báo.".

## 3. ACK và quyền thiếu

1. Trên K thu hồi "Trợ năng" và "Hiển thị trên ứng dụng khác". P bấm khoá.
   - P hiện "Máy của bé chưa bật quyền Trợ năng hoặc Hiển thị trên ứng dụng khác, nên chưa khoá được.".
2. Cấp lại quyền, bấm khoá lại: khoá được.
3. Trong DB, mỗi lệnh có `status`:
   - `pending` khi chưa gửi được push;
   - `sent` khi FCM nhận;
   - `completed` hoặc `failed` khi K báo lại (ACK).
   - Lệnh `completed`/`failed` có `executed_at` (giờ K báo lại).

## 4. Giờ ngủ và giới hạn thời gian

1. P: "Thiết lập giới hạn sử dụng" → bật "Giờ ngủ (tự khoá máy)", đặt khoảng giờ bắt đầu sau 2 phút. Bấm "Lưu quy tắc".
   - Đến giờ, K tự khoá. Hết giờ, K tự mở khoá.
2. Đặt "Giới hạn mỗi ngày" nhỏ hơn thời gian K đã dùng hôm nay.
   - Trong vài phút K tự khoá.
   - Bỏ giới hạn: K tự mở khoá.
3. P: "Thời gian sử dụng hôm nay" hiện số phút theo app, cập nhật mỗi 15 phút.

## 5. Mất mạng rồi có lại

1. K: tắt Wi-Fi và dữ liệu di động.
   - Sau khoảng 10 phút P hiện K là "Ngoại tuyến".
2. P: bấm khoá.
   - P hiện "Chờ máy của bé". Lệnh ở `pending` hoặc `sent`.
3. Sau 5 phút bật lại mạng trên K.
   - Trong vòng 1 phút K tự khoá và P hiện "Máy của bé đã khoá.".
4. Lặp lại với "Phát chuông từ xa", nhưng bật mạng lại sau hơn 30 phút.
   - K không đổ chuông.
   - P hiện "Máy của bé ngoại tuyến quá lâu, lệnh phát chuông đã bị bỏ qua.".
   - Khoá/mở khoá thì luôn được thực hiện, dù trễ bao lâu.
5. Ca phụ: K mất mạng, vuốt tắt app khỏi đa nhiệm, bật mạng lại.
   - Lệnh vẫn được thực hiện khi push tới hoặc khi mở lại app.

## 6. Gỡ app

1. Trên K thử gỡ SafeNet khi đang bật quyền quản trị thiết bị.
   - Android không cho gỡ ngay; phải tắt quyền quản trị trước.
2. Tắt quyền quản trị rồi gỡ SafeNet.
3. P: bấm khoá.
   - Lệnh nằm ở `pending`, P hiện "Chờ máy của bé".
   - Trong DB, `devices.fcm_token` của K bị xoá sau lần push lỗi đầu tiên.
   - Sau khoảng 10 phút P hiện K là "Ngoại tuyến".
4. Cài lại SafeNet trên K và đăng nhập.
   - K đăng ký lại thiết bị.
   - Lệnh cũ còn chờ được thực hiện (khoá/mở khoá), hoặc bị bỏ qua nếu là chuông/cảnh báo quá 30 phút.

## Báo lại

Gửi danh sách ca không đạt kèm:

- máy và Android/ROM;
- quyền đã cấp trên K;
- `id` và `status` của lệnh trong `phone_commands`;
- log `adb logcat | grep -i -E "safenet|flutter"` trên K quanh lúc lỗi.
