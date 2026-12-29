# Trang quản trị SafeNet

Tài liệu cho người phát triển, người vận hành và người kiểm tra trang quản trị.
Trang web nằm ở `admin-web/` trong kho ứng dụng Flutter; API, cơ sở dữ liệu và
tác vụ nền nằm trong kho này, tại `src/modules/admin`.

Tài liệu này không khẳng định hệ thống tuân thủ pháp luật hay an toàn tuyệt đối.
Mục 14 liệt kê những phần chưa được kiểm chứng trên dịch vụ thật.

## 1. Kiến trúc

```text
Trình duyệt nhân viên
  │  cookie phiên HttpOnly + mã CSRF giữ trong bộ nhớ
  ▼
Caddy (một tên miền)
  ├─ /        tệp tĩnh của admin-web (Flutter Web)
  └─ /api     NestJS
               ├─ AdminGuard: phiên, nguồn gọi, CSRF, quyền, MFA lại
               ├─ dịch vụ theo từng nghiệp vụ
               └─ AdminDb.run: một transaction gồm công việc và dòng nhật ký
                     │  SET LOCAL ROLE safenet_admin
                     ▼
                  PostgreSQL (Supabase): schema admin, view đã che, hàm có kiểm tra
```

- Trang web không gọi Supabase và không giữ khóa nào. Nó chỉ biết `/api/v1/admin`.
- Đăng nhập và mã xác thực do Supabase Auth xử lý. API giữ token của Supabase ở
  dạng mã hóa trong `admin.sessions`; trình duyệt chỉ nhận một mã phiên ngẫu nhiên.
- Mọi truy vấn của portal chạy dưới role `safenet_admin`. Role này không có quyền
  trên bảng vị trí, camera, SOS, trò chuyện, cuộc gọi, gia đình, nhắc nhở hay hồ sơ.
  Vì vậy một lỗi trong mã API cũng không đọc được các bảng đó.
- Bản ghi nào thuộc phạm vi của ai do row level security và hàm trong cơ sở dữ
  liệu quyết định, dựa trên phân công. API không tự lọc.
- Portal dùng một nhóm kết nối riêng tối đa 3 kết nối, nên không chiếm kết nối
  của ứng dụng.
- `ADMIN_PORTAL_ENABLED=false` (mặc định) làm mọi route `/admin` trả 404 và không
  ảnh hưởng ứng dụng.

## 2. Rủi ro đã xét

| Rủi ro | Cách chặn | Kiểm thử |
|---|---|---|
| Nhân viên tò mò đọc dữ liệu gia đình | Role cơ sở dữ liệu không có quyền; không có API hay nút "xem tất cả" | `database-rights`, `boundaries` |
| Đổi mã trên URL để mở hồ sơ không được giao | Row level security theo người phụ trách; trả 404 như khi không tồn tại | `support`, `security` |
| Mất mật khẩu nhân viên | Bắt buộc mã xác thực; không cho thay mã xác thực bằng mật khẩu | `admin-auth` |
| Đánh cắp phiên | Cookie HttpOnly, SameSite; hết hạn khi nghỉ và theo giờ; CSRF; kiểm tra Origin | `admin-auth` |
| Một người lạm quyền | Hạn chế tài khoản, thông báo, thay đổi nhân viên cần người khác duyệt | `security`, `announcements`, `staff` |
| Lập tài khoản phụ để tự duyệt | Không ai được duyệt đề xuất của người mình đã mời, hoặc của người có quan hệ mời với mình | `staff` |
| Sửa nội dung sau khi duyệt | Phê duyệt gắn với mã băm nội dung; nội dung khác thì bị từ chối | `security`, `announcements` |
| Xóa dấu vết | Nhật ký chỉ ghi thêm, có chuỗi băm, quyền sửa xóa bị thu hồi | `database-rights`, `admin-auth` |
| Dò email, số điện thoại | Phải nhập chính xác, chỉ khớp với tài khoản của vụ việc được giao, có hạn mức | `support`, `security` |
| Dữ liệu lọt vào nhật ký, lỗi, thư | Nhật ký chỉ nhận mã; lỗi có nội dung cố định | `boundaries` |
| Trang bị chèn mã | CSP chỉ cho tệp cùng nguồn; Flutter vẽ chữ, không dựng HTML từ dữ liệu | Playwright |
| Portal quá tải làm hỏng SOS | Nhóm kết nối riêng, tác vụ nền theo lô nhỏ, hạn chế không chạm SOS và cảnh báo | `security`, `announcements` |

Phần không chặn được: người có quyền quản trị cơ sở dữ liệu hoặc máy chủ có thể
đọc và sửa mọi thứ. Chuỗi băm chỉ giúp phát hiện việc sửa nhật ký nếu người sửa
không tính lại toàn bộ chuỗi.

## 3. Vai trò và phạm vi

Danh sách quyền nằm tại `src/modules/admin/core/admin-permissions.ts`. Mỗi nhân viên
có đúng một vai trò. Không có quyền "tất cả".

| Nghiệp vụ | Super Admin | Support | Security | Auditor |
|---|---|---|---|---|
| Tổng quan | Số liệu chung | Số liệu hỗ trợ | Số liệu bảo mật | Số thao tác của nhân viên trong 7 ngày, theo kết quả |
| Tài khoản đã che | Mọi tài khoản chưa xóa | Của yêu cầu được giao | Của sự cố được giao | Không |
| Tra bằng email, số điện thoại | Mọi tài khoản, phải nhập đúng cả địa chỉ hoặc số | Của yêu cầu được giao | Của sự cố được giao | Không |
| Gửi hướng dẫn cho người dùng | Mọi yêu cầu đang mở, tối đa 20 lần mỗi ngày | Yêu cầu được giao, tối đa 20 lần mỗi ngày | Không | Không |
| Danh sách chờ xóa, chỉ đọc | Mọi tài khoản chờ xóa | Của yêu cầu được giao | Không | Không |
| Yêu cầu hỗ trợ | Đọc, trả lời mọi yêu cầu; phân công | Được giao | Chỉ bản tóm tắt khi được chuyển | Không |
| Đánh giá ứng dụng | Thống kê và mọi nhận xét đã lọc | Thống kê và nhận xét đã lọc được giao | Không | Không |
| Sự cố | Xử lý mọi sự cố; phân công | Chuyển từ yêu cầu | Được giao | Không |
| Hạn chế tính năng | Đề xuất, đề nghị gỡ, duyệt đề xuất của người khác | Không | Đề xuất, đề nghị gỡ | Không |
| Thông báo | Soạn, gửi duyệt, duyệt bài của người khác | Không | Không | Không |
| Nhân viên | Đề xuất, duyệt chéo | Không | Không | Không |
| Nhật ký | Toàn bộ | Thao tác của mình | Của mình và của sự cố phụ trách | Toàn bộ |
| Kiểm tra toàn vẹn nhật ký | Có | Không | Không | Có |
| Hồ sơ và phiên của mình | Có | Có | Có | Có |

Trường được trả về cho một tài khoản: mã `TK-…`, email và số điện thoại đã che,
đã xác minh hay chưa, trạng thái, tháng tạo, các vụ việc mà người xem phụ trách.
Super Admin xem được danh sách mọi tài khoản theo quyết định của chủ dự án ngày
26/12/2026; trước đó chỉ thấy tài khoản trong đề xuất chờ duyệt. Cùng ngày, chủ dự
án cho Super Admin làm việc của Support và Security trên mọi vụ việc mà không cần
được giao, và tra tài khoản bằng email hay số điện thoại mà không cần mã vụ việc.
Vì nhật ký cũng ghi mã `TK-…`, họ đối chiếu được một thao tác với email đã che của
tài khoản đó.

Hệ thống vẫn chỉ tự giao việc cho Support và Security. Super Admin làm thay mà
không phải nhận việc; nhật ký ghi ai đã làm. Chuông báo của họ chỉ đếm việc chưa
có người phụ trách.

Không bao giờ trả về họ tên, ngày sinh, giới tính, ảnh, địa chỉ mạng, thiết bị,
lần trực tuyến gần nhất, quan hệ gia đình hay mã nội bộ.

## 4. Hợp đồng API

Tiền tố `/api/v1/admin`. Kiểu dữ liệu đầy đủ của từng đầu vào có trong Swagger tại
`/api/docs` khi `SWAGGER_ENABLED` bật.

Áp dụng cho mọi route trong bảng, trừ nhóm đăng nhập:

- Cần phiên đã qua mã xác thực. Thiếu hoặc hết hạn: `401 ADMIN_SESSION_EXPIRED`;
  mới qua mật khẩu: `401 ADMIN_MFA_REQUIRED`.
- Sai vai trò: `403 ACCESS_DENIED`. Ngoài phạm vi: `404`. Trùng hoặc trạng thái đã
  đổi: `409 STATE_CONFLICT`. Vượt hạn mức: `429 RATE_LIMIT_EXCEEDED`. Đầu vào sai
  hoặc có trường lạ: `400 VALIDATION_ERROR`. Không ghi được nhật ký: `503`.
- Yêu cầu ghi cần đúng Origin và tiêu đề `x-csrf-token`: nếu không,
  `403 ADMIN_REQUEST_UNTRUSTED`.
- Công việc và dòng nhật ký nằm trong cùng một transaction.
- Ngoài hạn mức riêng ghi trong bảng, giới hạn chung của API được áp dụng.

Vai trò: S Super Admin, H Support, A Security, K Auditor. Cột "MFA lại" nghĩa là
phải nhập lại mã trong `ADMIN_STEP_UP_MINUTES` phút gần nhất, nếu không nhận
`403 ADMIN_STEP_UP_REQUIRED`.

### Đăng nhập (10 lần mỗi phút trên mỗi địa chỉ cho các route nhận mật khẩu hoặc mã)

| Route | Ai gọi được | Nhật ký |
|---|---|---|
| `GET /auth/session` | Mọi người; chỉ trả trạng thái phiên của chính trình duyệt đó | Không |
| `POST /auth/sign-in` | Mọi người; khóa sau 5 lần sai trong 15 phút | Có |
| `POST /auth/mfa/enroll`, `POST /auth/mfa/verify` | Phiên vừa qua mật khẩu, trong 10 phút, tối đa 5 lần sai | Có |
| `POST /auth/step-up` | Nhân viên đã đăng nhập | Có |
| `POST /auth/sign-out` | Mọi người | Có |
| `POST /auth/invites/accept` | Người có liên kết mời còn hạn, một lần | Có |

### Nghiệp vụ

| Route | Vai trò | Phạm vi và đầu ra | MFA lại | Hạn mức riêng | Nhật ký |
|---|---|---|---|---|---|
| `GET /me` | SHAK | Hồ sơ, quyền và phiên của mình | | | `me.read` |
| `POST /me/sessions/end-others` | SHAK | Kết thúc phiên khác của mình | | | `me.end_sessions` |
| `GET /dashboard` | SHAK | Số liệu theo vai trò | | | `dashboard.read` |
| `GET /dashboard/work` | SHAK | Số việc đang chờ mình | | | `dashboard.read_work` |
| `GET /accounts` | SHA | Tài khoản đã che trong phạm vi; S thấy mọi tài khoản chưa xóa | | | `accounts.list` |
| `POST /accounts/search` | SHA | Mã tài khoản nếu email hoặc số khớp chính xác vụ việc được giao; S không cần mã vụ việc | | 30 mỗi giờ | `accounts.search` |
| `GET /accounts/{ref}` | SHA | Một tài khoản đã che | | | `accounts.read` |
| `POST /accounts/{ref}/guidance` | SH | Thư hướng dẫn tới địa chỉ đã lưu | | 20 mỗi ngày; mỗi loại một lần mỗi tài khoản mỗi ngày | `accounts.send_guidance` |
| `GET /deletion-requests` | SH | Tài khoản chờ xóa trong phạm vi, chỉ đọc; S thấy mọi tài khoản chờ xóa | | | `deletions.read` |
| `GET /tickets`, `GET /tickets/{ref}` | SH | Yêu cầu được giao; S thấy mọi yêu cầu | | | `tickets.list`, `tickets.read` |
| `GET /tickets/queue` | S | Mã, loại, mức ưu tiên, người phụ trách, tải công việc | | | `tickets.read_queue` |
| `POST /tickets/{ref}/assign` | S | Giao cho một Support; người cũ mất quyền ngay | | | `tickets.assign` |
| `POST /tickets/{ref}/replies` | SH | Trả lời hiện trong ứng dụng; gửi lại cùng mã không tạo bản thứ hai | | | `tickets.reply` |
| `POST /tickets/{ref}/notes` | SH | Ghi chú nội bộ, người dùng không thấy | | | `tickets.note` |
| `PATCH /tickets/{ref}` | SH | Trạng thái, mức ưu tiên; kiểm tra trạng thái cũ | | | `tickets.update` |
| `POST /tickets/{ref}/escalate` | SH | Tạo sự cố từ bản tóm tắt do nhân viên viết | | | `tickets.escalate` |
| `GET /ratings/summary` | SH | Số phiếu, điểm trung bình, phân bố | | | `ratings.read_summary` |
| `GET /ratings/comments` | SH | Nhận xét đã lọc được giao, không có tác giả; S thấy mọi nhận xét đã lọc | | | `ratings.read_comments` |
| `PATCH /ratings/comments/{ref}/status` | SH | Trạng thái xử lý; không đổi được số sao | | | `ratings.update_status` |
| `GET /security/summary` | SA | Số lượng và tín hiệu tổng hợp | | | `security.read_summary` |
| `GET /security/incidents`, `GET /security/incidents/{ref}` | SA | Sự cố được giao; S thấy mọi sự cố | | | `incidents.list`, `incidents.read` |
| `GET /security/incidents/queue` | S | Mã, loại, người phụ trách | | | `incidents.read_queue` |
| `POST /security/incidents` | SA | Mở sự cố kỹ thuật; của S thì giao cho Security nếu có | | | `incidents.open` |
| `PATCH /security/incidents/{ref}` | SA | Trạng thái theo thứ tự | | | `incidents.update` |
| `POST /security/incidents/{ref}/notes` | SA | Ghi chú | | | `incidents.note` |
| `POST /security/incidents/{ref}/account` | SA | Gắn tài khoản bị báo cáo, chỉ trong số người mà người báo cáo từng tiếp xúc | | 20 mỗi giờ | `incidents.link_account` |
| `POST /security/incidents/{ref}/assign` | S | Giao cho một Security | | | `incidents.assign` |
| `POST /security/incidents/{ref}/revoke-sessions` | A | Luôn trả `403 ADMIN_FEATURE_LOCKED`, xem mục 9 | Có | | `sessions.revoke` |
| `GET /restrictions`, `GET /restrictions/{ref}` | SA | Hạn chế trong phạm vi | | | `restrictions.list`, `restrictions.read` |
| `POST /restrictions` | SA | Đề xuất hạn chế có ngày kết thúc | Có | | `restrictions.propose` |
| `POST /restrictions/{ref}/lift` | SA | Đề xuất gỡ sớm | Có | | `restrictions.propose_lift` |
| `GET /approvals`, `GET /approvals/{ref}` | SA | S: mọi đề xuất. A: của mình | | | `approvals.list`, `approvals.read` |
| `POST /approvals/{ref}/decision` | S | Duyệt hoặc từ chối đề xuất của người khác | Có | | `approvals.decide`, `staff.changed` |
| `POST /approvals/{ref}/withdraw` | SA | Rút đề xuất của mình | | | `approvals.withdraw` |
| `GET /announcements`, `GET /announcements/{ref}` | S | Thông báo và số người nhận | | | `announcements.list`, `announcements.read` |
| `POST /announcements`, `PUT /announcements/{ref}` | S | Soạn, sửa bản nháp | | | `announcements.create`, `announcements.edit` |
| `POST /announcements/{ref}/submit` | S | Gửi duyệt đúng nội dung đang có | Có | | `announcements.submit` |
| `POST /announcements/{ref}/cancel` | S | Hủy trước giờ gửi | | | `announcements.cancel` |
| `GET /health` | SHAK | Tình trạng dịch vụ có đo thật; phần không đo được ghi rõ | | | `health.read` |
| `GET /staff`, `GET /staff/{code}`, `GET /staff/roles` | S | Nhân viên và bảng quyền | | | `staff.list`, `staff.read`, `staff.read_roles` |
| `POST /staff/invites` | S | Đề xuất mời | Có | 10 mỗi ngày | `staff.propose_invite` |
| `POST /staff/{code}/role`, `POST /staff/{code}/restore` | S | Đề xuất đổi vai trò, khôi phục | Có | | `staff.propose_role`, `staff.propose_restore` |
| `POST /staff/{code}/disable` | S | Vô hiệu ngay; nếu là Super Admin thì tạo đề xuất chờ người khác duyệt. Luôn giữ tối thiểu hai Super Admin | Có | | `staff.disable` |
| `POST /staff/{code}/resend-invite` | S | Gửi lại thư mời | Có | 10 mỗi ngày | `staff.resend_invite` |
| `GET /audit` | SHAK | Theo phạm vi ở mục 3 | | | `audit.read` |
| `GET /audit/integrity` | SK | Kiểm tra chuỗi băm | | | `audit.verify` |

`test/db/boundaries.db-spec.ts` giữ bảng vai trò này độc lập với mã nguồn. Thêm một
route mà quên khai báo ở đó thì kiểm thử hỏng.

### API cho ứng dụng

| Route | Việc |
|---|---|
| `GET`, `PUT`, `DELETE /me/app-rating` | Xem, gửi hoặc sửa, rút đánh giá của mình. Từ `RATING_MIN_AGE` tuổi; không có ngày sinh thì coi như chưa đủ tuổi |
| `GET`, `POST /me/tickets`, `GET /me/tickets/{ref}`, `POST /me/tickets/{ref}/messages` | Yêu cầu hỗ trợ của mình; ghi tối đa 10 lần mỗi phút |

## 5. Danh mục và vòng đời dữ liệu

Các thời hạn dưới đây là cấu hình khởi điểm cho thử nghiệm, chưa phải chính sách
chính thức. Chúng nằm tại `src/modules/admin/worker/admin-worker.constants.ts`. Tác vụ
nền dọn dẹp mỗi giờ và ghi số lượng đã xóa; không nhân viên nào chạy hay dừng được.

| Dữ liệu | Mục đích | Trường | Ai đọc | Lưu | Khi rút hoặc xóa tài khoản |
|---|---|---|---|---|---|
| Đánh giá (`public.app_ratings`) | Cải thiện ứng dụng | Số sao, điểm nổi bật, nhận xét mã hóa | Chính người gửi; S và H chỉ thấy số liệu | Đến khi rút | Xóa ngay |
| Nhận xét đã lọc | Đọc ý kiến | Văn bản đã che thông tin cá nhân, số sao, trạng thái | Support được giao | Theo đánh giá gốc | Xóa ngay; sửa đánh giá thì bản cũ bị thay |
| Hàng đợi thư | Gửi đánh giá và hướng dẫn | Loại thư, tài khoản, số lần thử; không có nội dung | Không ai | 30 ngày | Xóa theo tài khoản |
| Yêu cầu hỗ trợ | Trả lời người dùng | Loại, mô tả, tin nhắn, ghi chú nội bộ | Support được giao; người gửi (trừ ghi chú) | 365 ngày sau khi đóng | Xóa theo tài khoản |
| Sự cố | Xử lý vi phạm, chiếm tài khoản | Loại, tóm tắt, ghi chú, mã tài khoản | Security được giao | 365 ngày sau khi đóng | Xóa theo tài khoản liên quan |
| Hạn chế | Áp dụng có thời hạn | Tính năng, lý do, thời hạn | S, Security, chính người đó | 180 ngày sau khi hết | Xóa theo tài khoản |
| Đề xuất | Duyệt chéo | Nội dung, mã băm, người đề xuất, người duyệt | S; Security thấy của mình | 365 ngày, hoặc đến khi hạn chế liên quan bị xóa | Mã tài khoản không còn trỏ tới ai |
| Thông báo | Thông tin dịch vụ | Nội dung hai ngôn ngữ, giờ gửi, số lượng | S; mọi người dùng | 730 ngày | Bản trong hộp thư người dùng xóa theo tài khoản |
| Mã `TK-…` | Thay cho mã nội bộ | Mã ngẫu nhiên | Trong phạm vi | Theo tài khoản | Xóa; mã trong nhật ký không còn nối về hồ sơ |
| Nhân viên | Phân quyền | Mã, tên, email công việc, vai trò, người mời | S | Đến khi người vận hành xóa | Không áp dụng |
| Phiên và lời mời của nhân viên | Đăng nhập | Mã băm, token Supabase mã hóa, thời điểm | Chính người đó | 30 ngày sau khi hết hạn | Không áp dụng |
| Bộ đếm đăng nhập | Chống đoán mật khẩu | Mã băm của địa chỉ, số lần | Không ai | Hết cửa sổ 15 phút | Không áp dụng |
| Bộ đếm dịch vụ | Theo dõi tình trạng | Số lần, số lỗi, thời gian mỗi 5 phút | Theo vai trò | 90 ngày | Không chứa dữ liệu cá nhân |
| Nhật ký | Truy vết thao tác nhân viên | Giờ, mã nhân viên, vai trò, hành động, mã đối tượng, kết quả | Theo vai trò | 365 ngày, không ngắn hơn 90 | Chỉ còn mã không nối về hồ sơ |

Điểm cần biết:

- **Bản sao lưu.** Bản sao lưu của Supabase giữ dữ liệu đã xóa đến khi bản đó hết
  hạn theo gói dịch vụ. Sau khi khôi phục từ bản sao lưu, phải chạy lại việc xóa
  tài khoản đã quá hạn (tác vụ xóa tự chạy) trước khi mở portal.
- **Thư đánh giá.** Một bản được gửi đến hộp thư hỗ trợ. Khi người dùng rút đánh
  giá, hệ thống xóa bản trong cơ sở dữ liệu và thư chưa gửi, nhưng không thu hồi
  được thư đã gửi. Người giữ hộp thư phải tự xóa theo cùng thời hạn.
- **Khóa `ADMIN_DATA_KEY`.** Mất khóa thì không đọc lại được nhận xét gốc và mọi
  nhân viên phải đăng nhập lại. Lưu một bản ở nơi quản lý bí mật.
- **Ngưỡng thống kê.** `ADMIN_STATS_MIN_GROUP=1` theo quyết định của chủ dự án, nên
  số liệu nhóm nhỏ vẫn hiện. Tăng ngưỡng sẽ ẩn nhóm nhỏ, nhưng không chặn được
  việc so sánh số liệu giữa các ngày.

## 6. Luồng duyệt chéo

1. Người đề xuất nhập lại mã xác thực. Nội dung được cố định kèm mã băm.
2. Super Admin khác mở đề xuất, xem đúng nội dung và nhập lại mã xác thực.
3. Khi duyệt, cơ sở dữ liệu khóa, kiểm tra lại người duyệt, mã băm, thời hạn và
   trạng thái, rồi áp dụng trong cùng transaction.

| Đề xuất | Người đề xuất | Số người duyệt |
|---|---|---|
| Cảnh cáo, hiện 90 ngày, không khóa gì | Security, Super Admin | 1 |
| Khóa một tính năng, 1 đến 30 ngày | Security, Super Admin | 1 |
| Khóa cả hai tính năng, 1 đến 14 ngày | Security, Super Admin | 1 |
| Khóa cả hai tính năng, 15 đến 180 ngày | Security, Super Admin | 2 |
| Gỡ hạn chế sớm | Security, Super Admin | 1 |
| Phát hành thông báo | Super Admin | 1 |
| Mời, đổi vai trò, khôi phục nhân viên; vô hiệu một Super Admin | Super Admin | 1 |

Đề xuất không ai xử lý sẽ hết hạn sau 7 ngày.

Khi chỉ có hai Super Admin, đề xuất khóa từ 15 ngày trở lên do một Super Admin gửi
sẽ không đủ hai người duyệt. Để Security đề xuất, hoặc mời thêm Super Admin.

Người đề xuất, người được đề xuất thay đổi và người có quan hệ mời với một trong
hai không được duyệt. Hạn chế chỉ chạm hai tính năng: gửi tin nhắn và mời người
vào gia đình. Đăng nhập, SOS, té ngã, cảnh báo, cuộc gọi, vị trí, khôi phục tài
khoản và hỗ trợ không bao giờ bị hạn chế.

## 7. Cài đặt lần đầu

Làm trên môi trường thử nghiệm riêng trước. Không bao giờ chép dữ liệu người dùng
thật sang đó.

1. Tạo khóa: `openssl rand -base64 32`, đặt vào `ADMIN_DATA_KEY`.
2. Đặt `ADMIN_WEB_ORIGINS` đúng địa chỉ của trang, ví dụ `https://admin.example.com`.
3. Sao lưu cơ sở dữ liệu, rồi chạy `npx prisma migrate deploy`. Tám migration
   `20261225…` và `20261226…` chỉ thêm bảng, view và hàm, sửa quy tắc của phần quản
   trị, không sửa hay xóa cột đang dùng.
4. Trong Supabase: bật xác thực TOTP và giữ schema `admin` ngoài danh sách
   "Exposed schemas".
5. Khởi tạo hai Super Admin. Công cụ chỉ chạy được một lần và cần tên máy chủ cơ
   sở dữ liệu để xác nhận:

   ```bash
   node scripts/admin-bootstrap.mjs init --env .env.test --confirm <máy chủ DB> --web https://admin.example.com <email 1> "<tên 1>" <email 2> "<tên 2>"
   ```

   Hai liên kết in ra màn hình có hạn 48 giờ, dùng một lần. Chuyển từng liên kết
   cho đúng người qua kênh riêng. Email phải chưa từng dùng cho ứng dụng gia đình.
6. Đặt `ADMIN_PORTAL_ENABLED=true` và khởi động lại API.
7. Mỗi người mở liên kết, đặt mật khẩu, quét mã QR bằng ứng dụng xác thực rồi nhập
   mã 6 số.
8. Mời thêm một Super Admin thứ ba. Khi chỉ có hai người, hệ thống không cho vô
   hiệu ai vì luôn phải còn hai người hoạt động.

Quyền tối thiểu: kết nối của API phải được cấp role `safenet_admin` (migration tự
làm). Có thể dùng một tài khoản riêng qua `ADMIN_DATABASE_URL`.

### Mẫu Caddy

```caddyfile
admin.example.com {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options nosniff
		X-Frame-Options DENY
		Referrer-Policy no-referrer
		Permissions-Policy "camera=(), microphone=(), geolocation=()"
		Content-Security-Policy "frame-ancestors 'none'"
		-Server
	}
	handle /api/v1/admin/* {
		reverse_proxy 127.0.0.1:3000
	}
	handle /api/* {
		respond 404
	}
	handle {
		root * /srv/safenet-admin
		try_files {path} /index.html
		header Cache-Control no-cache
		file_server
	}
}
```

Chính sách nội dung đầy đủ nằm trong `admin-web/web/index.html`; `frame-ancestors`
chỉ có tác dụng khi gửi bằng tiêu đề, nên phải đặt ở Caddy. Nếu có thể, giới hạn
thêm địa chỉ mạng được vào tên miền này.

## 8. Phát hành và quay lui

| Bước | Việc | Điều kiện đi tiếp |
|---|---|---|
| 1 | Chạy migration và API mới, portal vẫn tắt | Ứng dụng cũ chạy bình thường một ngày |
| 2 | Phát hành ứng dụng có đánh giá và yêu cầu hỗ trợ | Gửi, sửa, rút được trên máy thật |
| 3 | Bật portal cho hai Super Admin | Đăng nhập, nhật ký, tổng quan đúng |
| 4 | Mời Support | Một yêu cầu đi trọn từ ứng dụng đến trả lời |
| 5 | Mời Security và Auditor | Diễn tập một hạn chế trên tài khoản thử |
| 6 | Gửi thông báo đầu tiên | Nội dung thử nghiệm nhỏ, có người theo dõi |

Quay lui:

- **Tắt portal:** `ADMIN_PORTAL_ENABLED=false`, khởi động lại. Ứng dụng không bị ảnh
  hưởng. Yêu cầu hỗ trợ và đánh giá vẫn được nhận và lưu.
- **Quay lại API cũ:** triển khai bản trước. Các bảng mới nằm yên. Lưu ý API cũ
  không biết trạng thái `staff`; hãy tắt portal và vô hiệu nhân viên trước.
- **Cơ sở dữ liệu:** không chạy migration ngược. Sửa lỗi bằng migration mới.
- **Dừng một thông báo:** hủy trước giờ gửi. Khi đã gửi, tắt API để dừng các lô
  còn lại; phần đã gửi không thu hồi được.
- **Dừng một hạn chế:** Security hoặc Super Admin đề xuất gỡ, một Super Admin khác duyệt. Mọi hạn chế đều
  tự hết theo ngày kết thúc, kể cả khi portal tắt.

## 9. Chức năng đang khóa

**Thu hồi phiên của người dùng** luôn bị từ chối. Phiên đăng nhập trên điện thoại
đang gắn với nhận SOS, cảnh báo té ngã và vị trí. Kết thúc phiên từ xa làm một
người được chăm sóc ngừng nhận hoặc gửi cảnh báo mà không ai biết. Chỉ mở khi có
bằng chứng trên thiết bị thật rằng các chức năng đó vẫn hoạt động, hoặc có cách
báo ngay cho người thân. Trong lúc đó, Support gửi thư hướng dẫn khôi phục và
người dùng tự đăng xuất thiết bị khác trong ứng dụng.

## 10. Xử lý sự cố

| Tình huống | Việc cần làm |
|---|---|
| Nghi nhân viên bị chiếm tài khoản | Super Admin vô hiệu người đó trong trang Nhân viên; phiên bị cắt ngay. Xem nhật ký theo mã nhân viên |
| Nghi Super Admin bị chiếm tài khoản khi chỉ có hai người | Người vận hành đặt `ADMIN_PORTAL_ENABLED=false`, rồi chạy `reset-mfa` cho người đó và đổi mật khẩu của họ trong Supabase |
| Nhân viên mất điện thoại xác thực | Người vận hành xác minh trực tiếp, rồi chạy `node scripts/admin-bootstrap.mjs reset-mfa --env <tệp> --confirm <máy chủ DB> <mã NV>` |
| Lời mời đầu tiên hết hạn | `node scripts/admin-bootstrap.mjs reinvite …` |
| Nhật ký báo sai chuỗi | Tắt portal, giữ nguyên cơ sở dữ liệu, so với bản sao lưu gần nhất từ dòng được báo |
| Portal trả 503 | Không ghi được nhật ký. Kiểm tra dung lượng và kết nối cơ sở dữ liệu; không tắt nhật ký để đi tiếp |
| Lộ `ADMIN_DATA_KEY` | Thay khóa: mọi nhân viên phải đăng nhập lại và nhận xét gốc cũ không đọc lại được |

## 11. Thu hồi quyền nhân viên

Vô hiệu Support, Security hoặc Auditor có hiệu lực ngay và không cần duyệt, vì chậm
trễ nguy hiểm hơn. Vô hiệu một Super Admin cần Super Admin khác duyệt. Hệ thống kết
thúc mọi phiên, hủy lời mời và giao lại công việc. Đề xuất mà người đó đã gửi vẫn
nằm trong danh sách nhưng không áp dụng được nữa, kể cả khi có người duyệt. Đổi vai trò và khôi phục cần người khác
duyệt; đổi vai trò cũng kết thúc mọi phiên. Mỗi yêu cầu đều đọc lại vai trò từ cơ sở dữ liệu, nên tab đang mở mất quyền
ở lần gọi kế tiếp.

## 12. Vận hành

- Tác vụ nền chạy mỗi 60 giây trong tiến trình API: phân công, báo trả lời, lời mời,
  thư, đề xuất quá hạn, đóng yêu cầu, dọn dữ liệu. Thông báo chạy mỗi 30 giây, theo
  lô 25 người. Nhiều bản API chạy cùng lúc không gửi trùng.
- Thư của portal tối đa 100 mỗi ngày và luôn nhường thư mã đăng nhập.
- Trang Tình trạng hệ thống chỉ hiện số đo thật. Mục nào không đo được ghi rõ.
- AI té ngã và cổng kết nối camera tự báo về mỗi 30 giây. Có trục trặc khi im lặng
  quá 2 phút, AI bị lỗi phải chạy lại trong 24 giờ qua, AI không đọc được hình quá 2
  phút, AI xử lý dưới 10 khung hình mỗi giây, cảnh báo chờ gửi quá 2 phút, có cảnh
  báo bị mất trong 24 giờ qua, hoặc ổ đĩa còn dưới 10%. Chuông báo của Super Admin
  đếm các trục trặc này. Chỉ có số tổng, không nêu camera hay gia đình nào. Số đo giữ
  trong bộ nhớ, nên sau khi API khởi động lại sẽ trống tới lần báo kế tiếp.
- Theo dõi log `Portal worker step failed` và `An admin audit row could not be written`.

## 13. Kiểm thử

```bash
npm run test:db                 # toàn bộ, trên PostgreSQL tạm tự dựng
npm test -- --runInBand
```

`test:db` dựng một cụm PostgreSQL mới, áp dụng mọi migration, chạy API thật và xóa
cụm khi xong. Supabase Auth, thư và push được thay bằng bản giả trong tiến trình,
nên không có gì ra ngoài mạng. Kiểm thử trình duyệt: xem `admin-web/README.md`.

### Kiểm tra thủ công theo vai trò

`node test/db/portal-server.mjs` (sau `npm run build`) mở API thử với bốn nhân viên
giả; cách dùng có trong đầu tệp.

- **Super Admin:** mở và trả lời được mọi yêu cầu, xử lý được mọi sự cố, đọc nhận xét
  đã lọc mà không thấy tên. Tra email không cần mã vụ việc. Không duyệt được đề xuất
  của mình. Không vô hiệu được khi chỉ còn hai người.
- **Support:** chỉ thấy yêu cầu được giao. Dán mã của yêu cầu khác vào "Mở theo mã"
  thì báo không tìm thấy. Trả lời hiện trong ứng dụng, ghi chú thì không.
- **Security:** không mở được yêu cầu hỗ trợ. Đề xuất hạn chế cần mã xác thực. Nút
  thu hồi phiên báo đang khóa.
- **Auditor:** chỉ có Tổng quan, Nhật ký, Tình trạng và phần cá nhân. Nhật ký không có
  nội dung hay email.
- **Mọi vai trò:** đăng xuất rồi bấm quay lại thì không còn dữ liệu; để yên quá
  `ADMIN_SESSION_IDLE_MINUTES` thì phải đăng nhập lại.

## 14. Chưa kiểm chứng

- Supabase thật: xác thực TOTP, quyền `anon` và `authenticated` qua Data API, chạy
  migration trên một dự án Supabase. Cần dự án thử nghiệm riêng và `backend/.env.test`.
- Thư qua SMTP thật và push qua Firebase thật.
- Ứng dụng trên thiết bị thật với các màn hình đánh giá và yêu cầu hỗ trợ.
- Tải lớn. Mọi kiểm thử dùng dữ liệu tổng hợp ít.
  Riêng danh sách tài khoản của Super Admin đã đo với 50.000 tài khoản giả: khoảng
  2,6 giây mỗi trang, tăng theo số tài khoản. Cần tối ưu trước khi vượt mức đó.
- Nội dung chính sách quyền riêng tư và quy định về dữ liệu trẻ em: cần người có
  chuyên môn duyệt trước khi phát hành.
