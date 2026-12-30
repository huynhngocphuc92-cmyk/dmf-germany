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
| Gửi lại                        | Workers Cron gọi Worker nội bộ mỗi 5 phút qua `WORKER_SELF_REFERENCE` và `DMF_OPS_TOKEN`. Hàng đợi Postgres áp dụng cho các form tiếp nhận. Thông báo từ cổng học viên và khu vực doanh nghiệp gửi trực tiếp, chưa có hàng đợi riêng.                             |
| AI                             | `DMF_AI_PROVIDER=workers-ai` dùng binding `AI` cho chatbot, tuyển dụng, ghép hồ sơ, lộ trình, ROI, quản trị, viết blog và văn bản học viên. Khi lỗi, không chuyển dữ liệu sang mô hình khác. Tài liệu scan chỉ được kiểm tra định dạng và chuyển cho người duyệt. |
| Hình ảnh                       | `DMF_UPLOAD_PROVIDER=r2` và `DMF_PUBLIC_MEDIA` cho ảnh bìa, giao diện và ảnh đại diện công khai. Ảnh gợi ý lấy từ thư viện bài viết đã xuất bản. Không đưa tài liệu học viên vào bucket công khai.                                                                |
| Theo dõi                       | Workers Logs, Traces và Analytics Engine thay GA4 và Sentry trong ứng dụng. `CF_ANALYTICS_API_TOKEN` dùng cho báo cáo. Lịch sử cũ ở dịch vụ cũ.                                                                                                                   |
| Hủy nhận thư                   | Workers KV lưu yêu cầu qua `UNSUBSCRIBES_KV`. Webhook đồng bộ ngoài không cấu hình trên production.                                                                                                                                                               |

## Phụ thuộc còn lại

- Supabase quản lý tài khoản, phiên, phân quyền, Postgres, thông báo chờ gửi và tài liệu riêng có URL ký hạn. Thư của Supabase Auth thuộc cấu hình xác thực riêng. Cần kiểm chứng phân quyền theo người dùng, tính nguyên tử, chống gửi trùng, sao lưu và khôi phục trước khi thay thế. Không dùng chung cơ sở dữ liệu D1 của ứng dụng khác.
- YouTube cung cấp video ngoài sau khi người xem đồng ý. OpenStreetMap cấp bản đồ tương tác. Các liên kết tìm kiếm và tác vụ IndexNow vẫn dùng hệ thống của công cụ tìm kiếm.
- GitHub lưu mã và chạy CI. Sau khi CI trên main thành công, workflow triển khai OpenNext lên Workers. Vercel không tham gia quy trình này.

## Kiểm tra và phục hồi

Chạy `npm run lint`, `npm run type-check`, `npm test`, `npm run test:smoke` và `npm run cf:build`. Kiểm tra trang hẹn, một câu hỏi chatbot không chứa dữ liệu cá nhân, quyền truy cập trang quản trị và địa chỉ ảnh R2. Đối chiếu hoạt động Cron trong Workers Logs. Không phát lại yêu cầu thật để kiểm thử.

Nếu cần phục hồi, chọn phiên bản Worker đã kiểm chứng trong Deployments và hoàn tác thay đổi tương ứng trong Git. Phiên bản cũ có thể cần các biến hoặc khóa cũ. Giữ bản gốc ảnh trong thời gian chuyển đổi. Khi khôi phục liên kết ảnh, chỉ đổi các dòng vẫn trỏ đến đúng bản sao đã đối chiếu. Không phát lại thư đã được chấp nhận gửi.
