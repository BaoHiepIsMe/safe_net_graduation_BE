# Thử cuộc gọi thoại/video trên máy thật

Cần: 2 máy Android có SafeNet (A = người gọi, B = người nhận), cùng một gia đình và có cuộc trò chuyện với nhau. Nên có 1 router Wi-Fi riêng và SIM có 4G ở cả hai máy.

Chuẩn bị:

1. Backend chạy bản mới. Nếu thử nhóm "Có TURN": đã cấu hình coturn theo `docs/call-signaling.md` (mục "TURN server (coturn)"), và `GET /calls/ice-servers` trả về một mục `turn:`.
2. Cài APK debug mới lên A và B.
3. Cả hai máy: cho phép Micro, Camera, Thông báo, "Thông báo toàn màn hình" (Android 14+).
4. MIUI/HyperOS: bật "Tự khởi chạy", "Hiển thị trên màn hình khoá" và tắt tối ưu pin cho SafeNet. ROM Pixel thường không cần.

Ghi lại từng ca: đạt / không đạt, máy, Android/ROM, mạng của mỗi máy, có TURN hay không, ảnh chụp nếu lỗi.

Mỗi ca dưới đây chạy 2 lần: một lần **không có TURN** (bỏ cấu hình TURN ở backend rồi khởi động lại) và một lần **có TURN**.

## 1. Gọi cơ bản

| Ca | Mạng A | Mạng B |
| --- | --- | --- |
| a | Wi-Fi | Cùng Wi-Fi đó |
| b | Wi-Fi | 4G |
| c | 4G | 4G (khác nhà mạng nếu được) |
| d | 4G | Wi-Fi khác (quán cà phê, Wi-Fi công ty) |

1. A gọi thoại B.
   - B đổ chuông trong vài giây, kể cả khi B đang tắt màn hình hoặc đã vuốt tắt app.
   - B trả lời: nghe rõ hai chiều trong vòng 5 giây.
2. Lặp lại với gọi video.
   - Hai bên thấy hình. Mạng yếu thì hiện "Mạng yếu, đã giảm chất lượng video", không rớt cuộc gọi.
3. Mong đợi khi không có TURN:
   - Ca a, b thường gọi được.
   - Ca c, d có thể không nối được (nhà mạng chặn kết nối trực tiếp). Ghi lại để so với lần có TURN.
4. Mong đợi khi có TURN: mọi ca đều nối được.

## 2. Đổi mạng giữa cuộc gọi

1. A và B đang gọi (ca 1b).
2. A tắt Wi-Fi để máy tự chuyển sang 4G.
   - Màn gọi hiện "Đang kết nối lại…".
   - Trong tối đa 15 giây cuộc gọi tự nối lại, tiếp tục đếm giờ.
   - Quá 15 giây không nối lại được thì kết thúc với "Mất kết nối". Không treo màn hình gọi.
3. Bật lại Wi-Fi: lặp lại bước 2 theo chiều 4G → Wi-Fi.
4. Lặp lại khi B là bên đổi mạng.
5. Ghi lại số giây từ lúc tắt Wi-Fi tới lúc nghe lại được, cho cả hai trường hợp có và không có TURN.

## 3. Tắt màn hình và chạy nền

1. Đang gọi thoại, A bấm nút nguồn tắt màn hình 1 phút.
   - Cuộc gọi vẫn chạy, vẫn nghe hai chiều.
   - Thanh thông báo có thông báo cuộc gọi đang diễn ra.
2. Đang gọi, A về màn hình chính và mở app khác 1 phút, rồi quay lại SafeNet.
   - Cuộc gọi vẫn chạy; bấm thông báo thì mở lại màn gọi.
3. Đang gọi thoại, áp máy lên tai: màn hình tắt (cảm biến tiệm cận), bỏ ra thì sáng lại.
4. B đang khoá màn hình, A gọi: màn cuộc gọi đến hiện đè lên màn khoá.

## 4. Thu hồi quyền khi đang gọi

1. Đang gọi video, A vào Cài đặt → Ứng dụng → SafeNet → Quyền → thu hồi Camera.
   - Android thường khởi động lại app khi thu hồi quyền. Mong đợi: cuộc gọi kết thúc gọn ở cả hai bên, B không bị treo ở "Đang kết nối lại…" quá 15 giây.
   - Gọi lại: app báo "Cần cấp quyền camera để bật video", vẫn gọi thoại được.
2. Lặp lại khi thu hồi Micro.
   - Gọi lại: app xin lại quyền Micro trước khi gọi.

## 5. Từ chối, nhỡ, máy bận

1. A gọi, B bấm "Từ chối": A thấy "Đã từ chối".
2. A gọi, B không trả lời: sau 45 giây (`CALL_RING_TIMEOUT_SECONDS`) A thấy "Không trả lời", B có cuộc gọi nhỡ trong thông báo.
3. A gọi, A huỷ trước khi B trả lời: B ngừng đổ chuông ngay (kể cả khi B đang tắt màn hình).
4. B đang trong cuộc gọi khác với C, A gọi B: A thấy "Máy bận".
5. B đăng nhập trên 2 máy, trả lời ở máy 1: máy 2 ngừng đổ chuông.

## 6. TURN (chỉ nhóm "Có TURN")

1. Gọi ca 1c. Android không có `chrome://webrtc-internals` cho app, nên kiểm tra phía server: log coturn có một phiên relay cho cuộc gọi này.
2. Gọi liên tục quá 1 giờ: cuộc gọi không rớt khi hết hạn mật khẩu TURN (server cho thêm 4 giờ ân hạn).

## Báo lại

Gửi danh sách ca không đạt kèm:

- máy và Android/ROM;
- mạng của mỗi máy, có TURN hay không;
- thời gian nối lại ở mục 2;
- log `adb logcat | grep -i -E "safenet|flutter|webrtc"` quanh lúc lỗi.

Nếu mục 2 thường rớt dù có TURN: báo lại để chỉnh thời gian chờ nối lại (hiện là 15 giây).
