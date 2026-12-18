# Danh sách test toàn bộ SafeNet (từ đầu đến cuối)

Dùng để thử toàn bộ app trên máy Android thật trước khi bảo vệ đồ án. Mỗi dòng: làm theo **Bước**, so với **Mong đợi**, đánh dấu `[x]` khi đạt. Ca không đạt thì ghi máy, Android/ROM, giờ, ảnh chụp và log `adb logcat | grep -i -E "safenet|flutter"`.

Các phần có hướng dẫn riêng chi tiết hơn:

- SOS, SMS/cuộc gọi qua SIM, té ngã, số dư: [sos-real-device-test-guide.md](sos-real-device-test-guide.md)
- Cuộc gọi thoại/video: [call-real-device-test-guide.md](call-real-device-test-guide.md)
- Quản lý điện thoại của trẻ: [phone-management-real-device-test-guide.md](phone-management-real-device-test-guide.md)

Ngoài phạm vi (không test): iOS, Google Play, xoá dữ liệu theo thời hạn. Camera chỉ test phần có trong app (thêm, xem, sửa, gỡ, nhận cảnh báo); độ chính xác của AI té ngã trên camera không đánh giá ở đây.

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
- [ ] **0.7** Kiểm tra tự động đều đạt trước khi test tay:
  - App: `flutter analyze` không có error/warning; `flutter test` tất cả pass.
  - Backend: `npm run typecheck`, `npm run lint:check`, `npm test`, `npm run build` đều đạt.
- [ ] **0.8** (Nếu thử camera) Có 1 camera Dahua cắm cùng Wi-Fi nhà với máy M, biết tài khoản/mật khẩu camera; gateway, media server và AI worker đang chạy.

## 1. Mở app, đăng ký, đăng nhập

- [ ] **1.1** Mở app lần đầu → màn splash rồi màn giới thiệu (onboarding). Vuốt hết → tới đăng nhập.
- [ ] **1.2** Đăng ký M với email mới, nhập họ tên, ngày sinh → đăng nhập được, hồ sơ có đủ thông tin.
- [ ] **1.3** Đăng ký trùng email → báo lỗi tiếng Việt, không treo màn hình.
- [ ] **1.4** Đăng nhập sai mật khẩu → báo lỗi rõ ràng.
- [ ] **1.5** Quên mật khẩu → nhận email đặt lại, đặt mật khẩu mới, màn "đặt lại thành công", đăng nhập lại được.
- [ ] **1.6** Tắt mạng rồi đăng nhập → báo mất mạng, không văng app.
- [ ] **1.7** Đóng hẳn app rồi mở lại → vẫn đăng nhập, vào thẳng trang chủ.
- [ ] **1.8** Đăng ký K với ngày sinh dưới 13 tuổi → giao diện trẻ em (child home).
- [ ] **1.9** Lần đầu vào app sau đăng nhập → thẻ "Thiết lập bảo vệ" hiện "Đã cấp {n}/{tổng} quyền"; bấm "Thiết lập ngay" → đi qua từng quyền, bỏ qua được từng bước, số quyền đã cấp cập nhật đúng.

## 2. Gia đình và vai trò

- [ ] **2.1** M chưa có gia đình → trang chủ trống, có nút tạo/tham gia gia đình.
- [ ] **2.2** M tạo gia đình (tên, ảnh gia đình) → M là chủ nhóm/người quản lý.
- [ ] **2.3** M mời A, K, T, E (theo cách mời trong "Thêm thành viên") → từng người nhận thông báo lời mời, chấp nhận được.
- [ ] **2.4** Người được mời từ chối → không vào gia đình, M thấy trạng thái tương ứng.
- [ ] **2.5** Danh sách thành viên hiện đúng vai trò (quản lý / người lớn / trẻ em / người cao tuổi).
- [ ] **2.6** Người chưa chấp nhận lời mời không xem được vị trí, SOS hay tin nhắn của gia đình.
- [ ] **2.7** M đánh dấu E là người được chăm sóc → E luôn hiện trên bản đồ gia đình, kể cả khi E tắt chia sẻ vị trí.
- [ ] **2.8** H (người chăm sóc thuê) chỉ thấy những người trong phạm vi được giao.
- [ ] **2.9** M xoá A khỏi gia đình → máy A nhận thông báo bị rời gia đình (`family.membership_revoked`), màn gia đình của A cập nhật ngay, A mất quyền xem dữ liệu gia đình.
- [ ] **2.10** Người lớn tự rời gia đình được ("Bạn chắc chắn muốn rời?"); trẻ em không tự rời được.
- [ ] **2.11** Cài đặt gia đình: đổi tên, đổi ảnh gia đình → mọi thành viên thấy thay đổi.
- [ ] **2.12** Mã mời & QR: M mở "Mã mời & Mã QR gia đình" → thấy mã và QR, "Chia sẻ QR" mở bảng chia sẻ. Người không phải chủ nhóm/quản lý → "Chỉ chủ nhóm hoặc quản lý mới xem được mã mời."
- [ ] **2.13** Tham gia bằng mã: A nhập mã mời thủ công → gửi yêu cầu; nhập sai mã → báo lỗi, không văng.
- [ ] **2.14** Tham gia bằng QR: quét QR bằng máy ảnh (thử bật flash) và chọn ảnh QR từ thư viện → đều vào được bước gửi yêu cầu. Ảnh không có QR → "Không tìm thấy mã QR trong ảnh."
- [ ] **2.15** Duyệt yêu cầu: M mở "Duyệt yêu cầu vào nhóm" → Duyệt hoặc Từ chối; người xin vào nhận thông báo kết quả. Người xin vào tự "Hủy yêu cầu" được khi đang chờ.
- [ ] **2.16** Nhiều gia đình: một tài khoản ở 2 gia đình → "Gia đình của tôi" liệt kê đủ, đổi gia đình hiện tại thì trang chủ, bản đồ, tin nhắn, lịch nhắc đổi theo.
- [ ] **2.17** Lưu trữ gia đình → gia đình chuyển vào "Gia đình đã lưu trữ", không còn hiện ở danh sách chính.
- [ ] **2.18** Chuyển quyền chủ nhóm cho A: thử cả "Chuyển, vẫn cùng quản lý" và "Chuyển, thôi quản lý" → vai trò của M và A đổi đúng, cả nhóm nhận thông báo đổi vai trò.
- [ ] **2.19** Biệt danh & quan hệ: M đặt biệt danh và quan hệ (Bà Nội, Bà Ngoại, Em gái…) cho thành viên → tên hiển thị đổi ở danh sách, bản đồ, tin nhắn.
- [ ] **2.20** Đề xuất đổi quan hệ: A đề xuất quan hệ mới → M nhận thông báo "{tên} đề xuất đổi quan hệ", duyệt/từ chối được.
- [ ] **2.21** Phân quyền thành viên: M đổi quyền chi tiết của A rồi "Lưu thay đổi phân quyền" → A nhận "Quyền của bạn vừa được cập nhật"; chi tiết thông báo liệt kê quyền cũ/mới.
- [ ] **2.22** Chi tiết thành viên: mở một thành viên → thấy vai trò, độ tuổi, pin, vị trí cuối, nút gọi; đúng với dữ liệu thật.

## 3. Hồ sơ và ngày sinh

- [ ] **3.1** Sửa họ tên, ảnh đại diện (chụp mới, chọn thư viện, quay về chữ cái viết tắt) → lưu được, các thành viên khác thấy thay đổi.
- [ ] **3.2** Sửa ngày sinh nhưng không đổi nhóm tuổi (vẫn người lớn) → lưu ngay.
- [ ] **3.3** T sửa ngày sinh để thành người lớn → snackbar "Đã gửi ngày sinh mới cho người quản lý gia đình duyệt.", ngày sinh cũ giữ nguyên, có dòng "đang chờ duyệt".
- [ ] **3.4** M nhận thông báo yêu cầu sửa ngày sinh → mở màn yêu cầu → Duyệt → ngày sinh của T đổi, T nhận thông báo kết quả.
- [ ] **3.5** Lặp lại 3.3, M bấm Từ chối → ngày sinh giữ nguyên, T nhận thông báo từ chối.
- [ ] **3.6** Một người không ở gia đình nào đổi nhóm tuổi → áp dụng ngay.
- [ ] **3.7** T sắp đủ 18 tuổi trong 30 ngày → M nhận thông báo "sắp đủ 18 tuổi" (một lần), chi tiết hiện "Còn {n} ngày" và "Chính sách độ tuổi". Vào đúng ngày sinh nhật 18 → T nhận lời chúc.

## 4. Vị trí và bản đồ gia đình

- [ ] **4.1** Cấp quyền vị trí "Luôn cho phép" → bản đồ gia đình hiện vị trí các thành viên đang chia sẻ.
- [ ] **4.2** Di chuyển 1–2 km với máy A → M thấy vị trí A cập nhật; xem được lịch sử di chuyển theo ngày (Hôm nay, Hôm qua, chọn ngày khác).
- [ ] **4.3** A tắt chia sẻ vị trí (toàn cục hoặc với gia đình) → M không còn thấy vị trí mới của A.
- [ ] **4.4** Màn "Ai có thể xem vị trí của tôi" liệt kê đúng người; chọn "Chỉ những người được chọn" → người bị bỏ không thấy vị trí nữa.
- [ ] **4.5** Máy A tắt mạng 10–20 phút rồi bật lại → các điểm vị trí lưu trên máy được gửi bù, lịch sử không bị hổng.
- [ ] **4.6** Máy E tắt hẳn lâu (mất tín hiệu) → người quản lý nhận thông báo mất tín hiệu vị trí.
- [ ] **4.7** Bộ lọc trên bản đồ (theo thành viên, ngoài vùng an toàn) và tìm thành viên/vùng → kết quả đúng; "Chọn lại bộ lọc" đưa về mặc định.
- [ ] **4.8** "Làm mới vị trí ngay" → vị trí thành viên cập nhật; "Cập nhật {thời gian}" đúng.
- [ ] **4.9** Chế độ cập nhật vị trí (Liên tục / tiết kiệm) đổi được, lưu sau khi mở lại app.

## 5. Vùng an toàn (geofence)

- [ ] **5.1** M tạo vùng an toàn (nhà, trường): chọn trên bản đồ, đặt bán kính, gán cho K.
- [ ] **5.2** K đi ra khỏi vùng → M nhận push và thông báo "rời vùng" (có nút trên push); trong lịch sử vùng có sự kiện.
- [ ] **5.3** K quay vào vùng → thông báo "vào vùng".
- [ ] **5.4** Sửa và xoá vùng → không còn thông báo cho vùng đã xoá.
- [ ] **5.5** "Lịch sử ra/vào" hiện tên thành viên và vùng, kể cả sự kiện mới tới qua realtime.
- [ ] **5.6** Mở thông báo vùng an toàn → vào đúng chi tiết vùng đó.

## 6. SOS (xem chi tiết ở hướng dẫn SOS)

- [ ] **6.1** Giữ nút SOS 3 giây khi có mạng → gia đình nhận báo động toàn màn hình, SMS và cuộc gọi qua SIM chạy (ca 1 trong hướng dẫn SOS).
- [ ] **6.2** Người nhận bấm "Xác nhận Đã nhận cảnh báo SOS" → máy gửi SOS ngừng gọi tiếp, hiện tên người đã nhận.
- [ ] **6.3** Bấm "Tôi đã an toàn" → SOS kết thúc, người nhận SMS nhận thêm SMS "đã an toàn".
- [ ] **6.4** SOS khi mất mạng (ca 2) → SMS đi ngay, SOS gửi bù khi có mạng, ghi "gửi trễ".
- [ ] **6.5** Bấm SOS rồi vuốt tắt app (ca 1.6) → các vòng gọi vẫn chạy; thông báo có nút "Tôi đã an toàn".
- [ ] **6.6** Máy 2 SIM, SIM hết tiền (ca 6) → gửi lại bằng SIM còn lại; người quản lý nhận "Không gửi được SMS SOS", chi tiết hiện "{lỗi}/{tổng} liên hệ chưa gửi được SMS dự phòng" và trạng thái từng liên hệ.
- [ ] **6.7** Lịch sử SOS và chi tiết SOS hiện đủ SMS/cuộc gọi (số bị che), bản đồ vị trí, "Chỉ đường GPS".
- [ ] **6.8** Danh sách liên hệ khẩn cấp: thêm (nhập tay, chọn từ danh bạ, chọn thành viên gia đình), sửa, xoá, đổi thứ tự. Không có liên hệ → màn SOS vẫn gọi được 113/115.
- [ ] **6.9** Đăng xuất khi đang có SOS chưa kết thúc → không gửi SMS "an toàn"; dữ liệu SOS trên máy bị xoá.
- [ ] **6.10** Bấm thông báo SOS → mở thẳng "Chi tiết SOS".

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
- [ ] **7.11** Người không có quyền mở lịch sử té ngã của thành viên khác → "Bạn không có quyền xem lịch sử té ngã của thành viên này."
- [ ] **7.12** Chi tiết té ngã có bản đồ vị trí, "Chọn người nhà để gọi" gọi được.

## 8. Thông báo và push

- [ ] **8.1** Danh sách thông báo hiện đủ loại, số chưa đọc đúng; mở một thông báo → đánh dấu đã đọc; "Đọc tất cả" đánh dấu hết.
- [ ] **8.2** Lọc theo tab (Tất cả, Khẩn cấp, Vùng AT, Yêu cầu, Nhắc nhở, Đã đọc) hoạt động; tab trống hiện trạng thái trống đúng loại.
- [ ] **8.3** Máy nhận tắt màn hình / vuốt tắt app → vẫn nhận push SOS, té ngã, tin nhắn, cuộc gọi đến.
- [ ] **8.4** Bấm vào push → mở đúng màn (chi tiết SOS, té ngã, cuộc trò chuyện, vùng, yêu cầu ngày sinh, yêu cầu vào nhóm, yêu cầu thêm giờ…).
- [ ] **8.5** Gửi lại push: tắt mạng máy nhận, tạo một sự kiện (ví dụ vùng an toàn), đợi 1–2 phút rồi bật mạng → push tới đúng **một** lần, không hiện 2 thông báo.
- [ ] **8.6** Tạo SOS, máy nhận tắt mạng, kết thúc SOS trước khi máy nhận có mạng → máy nhận không đổ chuông báo động cho SOS đã kết thúc.
- [ ] **8.7** Cài đặt thông báo: tắt "Cho phép thông báo" → không nhận push nữa (thông báo vẫn có trong danh sách).
- [ ] **8.8** Tắt push theo loại: lần lượt tắt từng công tắc (Khẩn cấp, Vị trí, Lịch nhắc, Tin nhắn, Hệ thống) → chỉ loại đó không còn push. Cuộc gọi đến, yêu cầu vào nhóm, yêu cầu đổi ngày sinh **vẫn** có push dù tắt hết.
- [ ] **8.9** Âm thanh/rung: tắt "Phát âm thanh", tắt "Rung thiết bị" → push mới đổi theo.
- [ ] **8.10** Kênh SOS ưu tiên: bấm "Cài đặt kênh SOS ưu tiên" → mở cài đặt kênh của Android. Bật Không làm phiền, cho phép kênh SOS ưu tiên → SOS/té ngã vẫn kêu. Thử các chế độ Không rung / Chỉ rung / Im lặng.
- [ ] **8.11** Lịch nhắc đến giờ hiện push có nút "Đã xong" / "Nhắc 10p"; bấm từng nút → đúng hành động, không mở app.
- [ ] **8.12** Thông báo mất quyền: A bị xoá khỏi gia đình rồi mở một thông báo cũ của gia đình đó → "Bạn không còn quyền truy cập gia đình của thông báo này."

## 9. Tin nhắn

- [ ] **9.1** Nhắn tin 1–1 giữa M và A → tin tới ngay, có trạng thái đã nhận/đã xem.
- [ ] **9.2** Tạo nhóm, thêm/bớt thành viên, đổi tên nhóm, rời nhóm. Người không phải quản lý nhóm → "Bạn không có quyền quản lý nhóm này".
- [ ] **9.3** Thả cảm xúc (reaction) vào tin.
- [ ] **9.4** Thu hồi tin → bên kia thấy "Tin nhắn đã bị thu hồi"; push của tin đó không còn hiện nội dung cũ.
- [ ] **9.5** Máy A tắt mạng, M gửi 10 tin, A bật mạng → A nhận đủ 10 tin đúng thứ tự (đồng bộ bù).
- [ ] **9.6** Push tin nhắn hiện tên người gửi và đoạn đầu nội dung; gom theo cuộc trò chuyện. Huy hiệu số tin chưa đọc trên thanh điều hướng đúng.
- [ ] **9.7** Sửa tin đã gửi → bên kia thấy nội dung mới.
- [ ] **9.8** Ghim tin (tối đa 3) → ghim tin thứ 4 báo "Chỉ có thể ghim tối đa 3 tin nhắn."; bỏ ghim được.
- [ ] **9.9** Chuyển tiếp tin sang cuộc trò chuyện khác.
- [ ] **9.10** Gửi ảnh (chụp mới, chọn thư viện) → hiện ảnh ở cả hai bên.
- [ ] **9.11** Tin nhắn thoại: giữ nút micro để ghi âm, thả để gửi, vuốt trái để huỷ; chưa cấp micro → "Cần cấp quyền micro để ghi âm".
- [ ] **9.12** "Chia sẻ vị trí trực tiếp" trong chat → bên kia thấy vị trí cập nhật, dừng chia sẻ được.
- [ ] **9.13** Lọc "Chưa đọc ({n})" trong danh sách cuộc trò chuyện đúng.
- [ ] **9.14** Gọi thoại/video từ màn chat; cuộc gọi nhỡ hiện trong chat "Chạm để gọi lại".

## 10. Cuộc gọi thoại/video (xem hướng dẫn cuộc gọi)

- [ ] **10.1** Gọi thoại và video giữa 2 máy ở các mạng khác nhau (ca 1).
- [ ] **10.2** Đổi mạng giữa cuộc gọi → "Đang kết nối lại…", nối lại trong 15 giây hoặc kết thúc "Mất kết nối" (ca 2).
- [ ] **10.3** Tắt màn hình, chạy nền, cảm biến tiệm cận (ca 3).
- [ ] **10.4** Từ chối, nhỡ (45 giây), huỷ, máy bận (ca 5).
- [ ] **10.5** Cuộc gọi đến khi máy khoá màn hình → hiện trên màn hình khoá, nghe được không cần mở khoá.
- [ ] **10.6** Đang gọi thoại chuyển sang video → chuyển màn đúng, không rớt cuộc gọi.
- [ ] **10.7** Loa ngoài/tai nghe: chọn loa ngoài ở cuộc gọi trước, gọi cuộc mới → quay về mặc định.

## 11. Nhắc nhở

- [ ] **11.1** M tạo nhắc nhở uống thuốc cho E: một lần, hằng ngày, hằng tuần, hằng tháng; chọn mức ưu tiên, ghi chú.
- [ ] **11.2** Đến giờ → E nhận thông báo; E bấm "Đã xong" → M thấy hoàn thành.
- [ ] **11.3** E không xác nhận trong 60 phút → nhắc nhở thành "bỏ lỡ", không xác nhận được nữa.
- [ ] **11.4** Xem lịch trong ngày (agenda) và lịch sử nhắc nhở.
- [ ] **11.5** H chỉ sửa/xoá được nhắc nhở của người trong phạm vi chăm sóc.
- [ ] **11.6** Một lịch nhắc cho nhiều người cùng lúc → hiện "{n} người", chi tiết hiện "Người thực hiện hôm nay ({xong}/{tổng} đã xong)".
- [ ] **11.7** Hằng tháng ngày 31 → tháng không có ngày 31 nhắc vào ngày cuối tháng.
- [ ] **11.8** Chi tiết lịch nhắc: "Nhắc lại" → E nhận lại thông báo; bấm lần nữa trong 1 phút → "Vui lòng đợi 1 phút trước khi nhắc lại."
- [ ] **11.9** "Hoàn thành thay?" → xác nhận → lịch sử ghi "{tên} xác nhận thay · {giờ}".
- [ ] **11.10** Quản lý lịch nhắc: tab Đang bật / Đã dừng; dừng rồi "Khôi phục" được; "Xóa lịch nhắc" xoá hẳn.
- [ ] **11.11** Lịch sử 30 ngày: chọn tháng / khoảng ngày → "Tỉ lệ đúng giờ" đúng; xác nhận sau 60 phút tính là trễ.
- [ ] **11.12** Bộ lọc loại nhắc (Uống thuốc, Tái khám, Giờ học…) và lọc theo thành viên/nhóm trên màn lịch nhắc hôm nay; không có kết quả → "Không có lịch phù hợp bộ lọc".

## 12. Báo cáo hằng ngày

- [ ] **12.1** Mở báo cáo hằng ngày của E → có số liệu của ngày (theo múi giờ của E): té ngã, lịch nhắc đúng hạn/trễ/bỏ lỡ, thời gian dùng máy.
- [ ] **12.2** Ngày không có dữ liệu → hiện trạng thái trống, không lỗi.
- [ ] **12.3** "Xem các ngày trước" / "Chọn ngày xem báo cáo" → đổi được ngày; so sánh "7 ngày trước · {n}% hoàn thành" đúng.
- [ ] **12.4** "Phân tích bằng AI" → hiện "Đang phân tích…" rồi "Nhận xét của Gemini"; AI lỗi → "Chưa có nhận xét AI. Số liệu vẫn được cập nhật."
- [ ] **12.5** Chia sẻ báo cáo → mở bảng chia sẻ; lỗi → "Không chia sẻ được báo cáo. Vui lòng thử lại."
- [ ] **12.6** Người không theo dõi ai / không có quyền → hiện đúng thông báo hướng dẫn, nút "Mở danh sách thành viên".

## 13. Quản lý điện thoại của trẻ (xem hướng dẫn riêng)

- [ ] **13.1** Khoá / mở khoá máy K từ máy M (ca 1).
- [ ] **13.2** Phát chuông, gửi cảnh báo (ca 2).
- [ ] **13.3** Thiếu quyền → báo lỗi đúng (ca 3).
- [ ] **13.4** Giờ ngủ, giới hạn thời gian, thời gian sử dụng hôm nay, "Dùng nhiều nhất" (ca 4).
- [ ] **13.5** Mất mạng rồi có lại, gỡ app (ca 5–6).
- [ ] **13.6** Tìm máy: M bấm đổ chuông → máy K hiện "ĐANG ĐỔ CHUÔNG TÌM MÁY", "{tên} đang tìm điện thoại của con!"; K bấm "Dừng đổ chuông" hoặc M bấm "Dừng chuông" → ngừng kêu.
- [ ] **13.7** Sắp hết / hết giờ dùng máy → K nhận "Sắp hết thời gian dùng máy hôm nay" rồi "Đã hết thời gian dùng máy hôm nay".
- [ ] **13.8** Xin thêm giờ: K gửi "Yêu cầu thêm thời gian" (kèm lời nhắn) → M nhận thông báo, bấm "Đồng ý thêm 15 phút" → K nhận "Đã được thêm 15 phút trong hôm nay." và giờ còn lại tăng.
- [ ] **13.9** M từ chối (ghi lý do) → K nhận "Yêu cầu thêm giờ bị từ chối."; yêu cầu để quá hạn → "Yêu cầu đã hết hạn."
- [ ] **13.10** K ở 2 gia đình → thêm giờ ở một gia đình không bỏ giới hạn của gia đình kia; giờ đi ngủ không đổi.

## 14. Bảo vệ nền và số dư SIM

- [ ] **14.1** Bảo vệ nền: bật/tắt, cấp quyền từng mục (vị trí nền, thông báo, trợ năng, truy cập dữ liệu sử dụng, SMS/Điện thoại).
- [ ] **14.2** Khởi động lại máy → bảo vệ nền tự chạy lại (nếu đã bật).
- [ ] **14.3** "Kiểm tra số dư ngay" → hiện kết quả; số dư dưới 10.000 đ → người quản lý nhận cảnh báo, chi tiết hiện "Số dư ước tính" và "Mức khuyến nghị 10.000 đ".
- [ ] **14.4** Nhà mạng trả lời lạ (không đọc được) 2 sáng liền → người quản lý nhận cảnh báo "Không xác định được số dư SIM"; trong DB `sim_balance_checks.ussd_shape` chỉ có `#` thay cho chữ số.
- [ ] **14.5** Nhật ký nền (Giới thiệu → Nhật ký nền) có các dòng ghi nhận.

## 15. Cài đặt và bảo mật

- [ ] **15.1** Khoá sinh trắc học: bật → mở app phải xác thực; màn đếm ngược té ngã và báo động SOS **không** đòi vân tay.
- [ ] **15.1a** Bật khoá: app bắt **tạo mã PIN 6 số trước** (nhập 2 lần), rồi mới hỏi vân tay. `123456`, `111111` bị từ chối ("quá dễ đoán"); nhập lại sai → "Mã PIN không khớp". Bấm quay lại ở màn tạo PIN → công tắc vẫn tắt.
- [ ] **15.1b** Mở app: huỷ hoặc quét sai vân tay → hiện bàn phím PIN; nhập đúng → vào app. Có nút "Dùng sinh trắc học" để thử lại vân tay.
- [ ] **15.1c** Xoá hết vân tay trong Cài đặt máy → mở app: hiện ngay bàn phím PIN, không hỏi vân tay.
- [ ] **15.1d** Nhập sai PIN 5 lần → "Thử lại sau 30 giây"; tắt hẳn app rồi mở lại vẫn phải chờ. Sai tiếp → chờ 1 phút, 2 phút… (tối đa 15 phút).
- [ ] **15.1e** Cài đặt → Sinh trắc học → "Đổi mã PIN": phải nhập PIN cũ đúng mới đặt PIN mới.
- [ ] **15.1f** Quên PIN: ở màn khoá bấm "Đăng xuất" → đăng nhập lại bằng mật khẩu → khoá đang tắt trên máy này; bật lại phải tạo PIN mới.
- [ ] **15.2** Giao diện sáng/tối/theo hệ thống; đổi màu chủ đạo → nút và thẻ nổi bật đổi theo trên mọi màn.
- [ ] **15.3** Ngôn ngữ Việt/Anh: đổi sang tiếng Anh rồi đi qua **mọi** phần 1–16 → không còn chữ tiếng Việt (kể cả tiêu đề thông báo hệ thống, kênh thông báo Android, nhãn có số như "All (3)", "Completed at 08:00", "10,000 VND").
- [ ] **15.4** Trung tâm trợ giúp: tìm kiếm (từ khoá không có → "Không tìm thấy kết quả cho …"), mở chủ đề, bấm "Hướng dẫn này có hữu ích?".
- [ ] **15.5** Đăng xuất → về màn đăng nhập; đăng nhập tài khoản khác trên cùng máy không thấy dữ liệu (SOS, hàng đợi, tin nhắn) của tài khoản cũ.
- [ ] **15.6** Liên hệ hỗ trợ: gọi hotline mở trình gọi, email mở app email; gửi yêu cầu với mô tả quá ngắn → báo cần ít nhất {n} ký tự.
- [ ] **15.7** Điều khoản / Chính sách bảo mật mở được, có ngày cập nhật và phiên bản.
- [ ] **15.8** Đánh giá app: chấm sao, góp ý, gửi → "Cảm ơn bạn đã phản hồi!"; mở cửa hàng ứng dụng lỗi → báo lỗi, không văng.
- [ ] **15.9** Giới thiệu app hiện đúng "Phiên bản {x}".
- [ ] **15.10** Màn "Bạn muốn dùng ứng dụng với giao diện nào?" khi mới vào: chọn "Tiêu chuẩn" hoặc "Người cần được chăm sóc" → trang chủ đổi theo; đổi lại được ở Cá nhân > Giao diện, lưu sau khi mở lại app.

## 16. Giao diện trẻ em

- [ ] **16.1** K đăng nhập → màn trẻ em đơn giản, có nút SOS lớn ("Nhấn khi cần giúp đỡ!").
- [ ] **16.2** K không vào được các phần quản lý gia đình, không tự rời gia đình.
- [ ] **16.3** Thẻ "Nhắc nhở hôm nay": hoàn thành được; "Đến giờ rồi!" khi tới giờ; lỗi tải → "Chưa tải được nhắc nhở. Chạm để thử lại."
- [ ] **16.4** Thẻ giờ dùng máy: "Còn {thời gian}", "Giờ ngủ {giờ}", "Hết giờ rồi" đúng với cài đặt của M.
- [ ] **16.5** Các tab trẻ em (bản đồ, tin nhắn, thông báo, hồ sơ) mở được, nội dung đúng của K.

## 17. Camera tại nhà

- [ ] **17.1** Người không phải quản lý mở "Camera tại nhà" → không có nút thêm, "Chỉ người quản lý gia đình mới thêm được camera."
- [ ] **17.2** M "Thêm camera": "Tìm camera trong mạng" (quét dải /24) thấy camera Dahua; hoặc nhập IP tay (IP sai → "IP chưa hợp lệ"); nhập tên, tài khoản, mật khẩu → camera vào danh sách.
- [ ] **17.3** Danh sách camera hiện "Trực tuyến"/ngoại tuyến đúng; rút điện camera → chuyển ngoại tuyến, "Kết nối lại camera" sau khi cắm lại.
- [ ] **17.4** "Xem trực tiếp" → có hình; camera ngoại tuyến → "Chưa có luồng trực tiếp".
- [ ] **17.5** "Sửa tên & Cài đặt AI té ngã": đổi tên, bật/tắt AI té ngã, chọn người được theo dõi → lưu được.
- [ ] **17.6** Gỡ camera ("Xóa camera khỏi gia đình") → hỏi xác nhận, camera biến mất ở mọi máy.
- [ ] **17.7** Camera phát hiện người té (AI bật) → các thành viên theo dõi nhận "Cảnh báo Camera AI"; chi tiết có "Mở Camera trực tiếp", "Gọi về nhà"; camera đã bị gỡ → "Không tìm thấy camera của sự kiện này."

## 18. Backend và dữ liệu (kiểm tra sau cùng)

- [ ] **18.1** Không có lỗi 5xx trong log backend suốt buổi test.
- [ ] **18.2** `notification_deliveries`: các dòng `failed` có lý do; không có dòng `pending` nào có `next_attempt_at` quá hạn lâu.
- [ ] **18.3** Log backend không chứa nội dung USSD, token FCM, số điện thoại đầy đủ hay mật khẩu camera.
- [ ] **18.4** Đo thời gian SOS: `sos_events.pressed_at` → `notification_deliveries.sent_at` → `notifications.received_at` (mục 8 hướng dẫn SOS).
- [ ] **18.5** Log app (`adb logcat`) không có exception không bắt; các cảnh báo `AppLogger` (CallKit, đăng xuất, ghi âm…) nếu có thì ghi lại để xem nguyên nhân.

## Tổng kết

| Phần | Số ca | Đạt | Không đạt | Ghi chú |
| --- | --- | --- | --- | --- |
| 0. Chuẩn bị | 8 | | | |
| 1. Đăng ký, đăng nhập | 9 | | | |
| 2. Gia đình | 22 | | | |
| 3. Hồ sơ, ngày sinh | 7 | | | |
| 4. Vị trí | 9 | | | |
| 5. Vùng an toàn | 6 | | | |
| 6. SOS | 10 | | | |
| 7. Té ngã | 12 | | | |
| 8. Thông báo, push | 12 | | | |
| 9. Tin nhắn | 14 | | | |
| 10. Cuộc gọi | 7 | | | |
| 11. Nhắc nhở | 12 | | | |
| 12. Báo cáo hằng ngày | 6 | | | |
| 13. Quản lý điện thoại | 10 | | | |
| 14. Bảo vệ nền, số dư | 5 | | | |
| 15. Cài đặt, bảo mật | 16 | | | |
| 16. Giao diện trẻ em | 5 | | | |
| 17. Camera tại nhà | 7 | | | |
| 18. Backend, dữ liệu | 5 | | | |
