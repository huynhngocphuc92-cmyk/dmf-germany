# Vận hành DMF Talents trên Cloudflare

## Nơi kiểm tra

- [Quản trị dịch vụ](https://www.dmf-talents.de/admin/settings) kiểm tra cấu hình của Worker, kết nối cơ sở dữ liệu, hàng đợi và địa chỉ nhận. Dòng “Đã cấu hình” chỉ xác nhận các thành phần cần thiết có mặt.
- [Yêu cầu](https://www.dmf-talents.de/admin/requests) là nơi đối chiếu yêu cầu gốc. [Lịch sử thông báo](https://www.dmf-talents.de/admin/notifications) ghi nhận việc nhà cung cấp chấp nhận gửi. Kiểm tra kết quả cuối trong Cloudflare Email Service → Activity log. Trạng thái delivered chỉ xác nhận máy chủ nhận đã chấp nhận thư.
- [Thống kê](https://www.dmf-talents.de/admin/analytics) đọc Workers Analytics Engine. Các lượt gửi có đồng ý thống kê chỉ được đếm khi lưu mới thành công. Số liệu có thể được lấy mẫu. Nội dung form, địa chỉ email và mã hồ sơ không được đưa vào sự kiện này.

## Cấu hình

Dùng `wrangler.jsonc` làm nguồn cấu hình cho Worker `dmf-talents`. Lệnh `npm run cf:build` lấy các giá trị công khai từ cùng tệp cho Next.js. Quản lý khóa riêng trong Workers → Settings → Variables and Secrets. Mọi thay đổi trong tệp cấu hình cần một lần triển khai. Giao diện quản trị chỉ đọc.

| Tác vụ                         | Dịch vụ và giới hạn                                                                                                                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Website, bộ nhớ đệm, chống bot | Workers, Workers Assets, Images, R2, Durable Objects, Turnstile và Rate Limiting.                                                                                                                                                                                 |
| Liên hệ và đặt hẹn             | `/termin` nhận yêu cầu hẹn. Nhân viên xác nhận giờ sau. `APPOINTMENT_EMAIL` áp dụng cho yêu cầu hẹn và phỏng vấn ở khu vực doanh nghiệp. Nếu chưa có, hệ thống dùng `CONTACT_EMAIL`. Hộp thư nhận do Zoho quản lý.                                                |
| Thư giao dịch                  | `DMF_MAIL_PROVIDER=cloudflare` dùng `DMF_EMAIL`. Giữ địa chỉ gửi `SMTP_FROM` khớp danh sách cho phép. Không đổi MX của tên miền chính khi cấu hình gửi thư. Tắt lưu bản xem trước nội dung thư. Không gửi tiếp qua Telegram hoặc Resend nếu có lỗi.               |
| Gửi lại                        | Workers Cron gọi Worker nội bộ mỗi 5 phút qua `WORKER_SELF_REFERENCE` và `DMF_OPS_TOKEN`. Hàng đợi D1 áp dụng cho các form tiếp nhận. Thông báo từ cổng học viên và khu vực doanh nghiệp gửi trực tiếp, chưa có hàng đợi riêng.                                   |
| AI                             | `DMF_AI_PROVIDER=workers-ai` dùng binding `AI` cho chatbot, tuyển dụng, ghép hồ sơ, lộ trình, ROI, quản trị, viết blog và văn bản học viên. Khi lỗi, không chuyển dữ liệu sang mô hình khác. Tài liệu scan chỉ được kiểm tra định dạng và chuyển cho người duyệt. |
| Hình ảnh                       | `DMF_UPLOAD_PROVIDER=r2` và `DMF_PUBLIC_MEDIA` cho ảnh bìa, giao diện và ảnh đại diện công khai. Ảnh gợi ý lấy từ thư viện bài viết đã xuất bản. Không đưa tài liệu học viên vào bucket công khai.                                                                |
| Theo dõi                       | Workers Logs, Traces và Analytics Engine thay GA4 và Sentry trong ứng dụng. `CF_ANALYTICS_API_TOKEN` dùng cho báo cáo. Lịch sử cũ ở dịch vụ cũ.                                                                                                                   |
| Hủy nhận thư                   | Workers KV lưu yêu cầu qua `UNSUBSCRIBES_KV`. Webhook đồng bộ ngoài không cấu hình trên production.                                                                                                                                                               |

## Dữ liệu và đăng nhập

- Worker đọc và ghi qua `DMF_DB` trên D1 tại EU. Tài khoản và phiên được kiểm tra trên máy chủ. Đăng nhập lại sau khi chuyển đổi, dùng mật khẩu hiện có. Phiên cũ và liên kết đăng nhập cũ không được chuyển. Thư xác nhận và đặt lại mật khẩu đi qua `DMF_EMAIL`.
- `DMF_PRIVATE_MEDIA` sử dụng bucket R2 riêng tại EU. Người dùng cần phiên hợp lệ, quyền đọc và chữ ký có thời hạn. Đặt `DMF_AUTH_SECRET` trong Workers Secrets. Không công khai bucket này. Ảnh công khai dùng `DMF_PUBLIC_MEDIA`.
- Dùng `npx wrangler d1 migrations list DMF_DB --remote` để kiểm tra lịch sử lược đồ. Thử các thay đổi với `npx wrangler d1 migrations apply DMF_DB --local` trước khi áp dụng lên D1 thật. Không chạy lại script nhập cũ trên cơ sở dữ liệu đang hoạt động.
- Các script nội dung Python dùng `scripts/dmf_d1.py` với phiên Wrangler hoặc `CLOUDFLARE_API_TOKEN`. Kiểm tra dữ liệu đầu vào trước khi chạy `sync-to-d1.py` hoặc `sync-phase13-to-d1.py` vì các lệnh này có thể xuất bản bài viết.

## Phụ thuộc còn lại

- YouTube cung cấp video ngoài sau khi người xem đồng ý. OpenStreetMap cấp bản đồ tương tác. Các liên kết tìm kiếm và tác vụ IndexNow vẫn dùng hệ thống của công cụ tìm kiếm.
- GitHub lưu mã và chạy CI. Sau khi CI trên main thành công, workflow triển khai OpenNext lên Workers. Vercel không tham gia quy trình này.

## Kiểm tra và phục hồi

Chạy `npm run lint`, `npm run type-check`, `npm test`, `npm run test:smoke` và `npm run cf:build`. Kiểm tra trang hẹn, một câu hỏi chatbot không chứa dữ liệu cá nhân, quyền truy cập trang quản trị và địa chỉ ảnh R2. Đối chiếu hoạt động Cron trong Workers Logs. Không phát lại yêu cầu thật để kiểm thử.

Sao lưu D1 bằng `npx wrangler d1 export DMF_DB --remote --output=<tệp-riêng.sql>` trên ổ mã hóa, ngoài Git, với quyền đọc riêng. Bản xuất có dữ liệu riêng và thông tin xác thực đã băm. Thử nạp vào SQLite trống, kiểm tra `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, số dòng, nội dung và đối chiếu tệp R2 riêng biệt. Công cụ sao lưu PostgreSQL cũ chỉ áp dụng cho kho lưu trữ trước chuyển đổi.

Để phục hồi ứng dụng, ưu tiên phiên bản Worker đã kiểm thử với D1. Nếu phục hồi dữ liệu, tạo bản sao trước, kiểm tra trên cơ sở dữ liệu tách biệt và đối chiếu thay đổi từ sau thời điểm sao lưu. Giữ nguyên trạng thái thư đã gửi để tránh gửi lặp. Không bật lại khóa Supabase cũ đã bị lộ. Nếu buộc phải dùng bản PostgreSQL, cần khóa mới, cấu hình kết nối tương thích và đồng bộ phần phát sinh trước khi mở lại chức năng ghi.
