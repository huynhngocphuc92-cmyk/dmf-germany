import Link from "next/link";
import { IndexNowControl } from "./indexnow-control";
import { WORKERS_AI_MODEL } from "@/lib/ai/text";
import { requireAdmin } from "@/lib/auth/admin";
import { workerBindings, workersAIEnabled } from "@/lib/cloudflare/services";
import { teamRecipient } from "@/lib/email/routing";
import { operationsHealth } from "@/lib/ops/health";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  await requireAdmin();
  const env = workerBindings();
  const { checks } = await operationsHealth();
  const delivery = checks.configuration;
  const queue = checks.notifications;
  const items = [
    [
      "Cơ sở dữ liệu & Đăng nhập",
      "Cloudflare D1 · dmf-talents-db (EU)",
      !!env?.DMF_DB && checks.database.status === "ok",
    ],
    [
      "Hồ sơ riêng học viên",
      "Cloudflare R2 · dmf-talents-private (EU)",
      !!env?.DMF_PRIVATE_MEDIA?.put,
    ],
    ["Ảnh công khai & Media", "Cloudflare R2 · dmf-talents-media", !!env?.DMF_PUBLIC_MEDIA?.put],
    [
      "Thư giao dịch",
      "Cloudflare Email Sending",
      delivery.smtpConfigured && delivery.deliveryEnabled,
    ],
    [
      "AI văn bản",
      workersAIEnabled() ? WORKERS_AI_MODEL : "Tắt",
      workersAIEnabled() && !!env?.AI?.run,
    ],
    [
      "Thống kê",
      "Workers Analytics Engine",
      !!env?.DMF_TALENTS_ANALYTICS && !!process.env.CF_ANALYTICS_API_TOKEN,
    ],
    [
      "Chặn bot",
      "Cloudflare Turnstile",
      !!(
        process.env.TURNSTILE_SECRET &&
        process.env.TURNSTILE_HOSTNAMES &&
        process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
      ),
    ],
    [
      "Giới hạn yêu cầu",
      "Workers Rate Limiting",
      !!(env?.DMF_RL_API && env?.DMF_RL_CHAT && env?.DMF_RL_CONTACT),
    ],
    [
      "Gửi lại thông báo",
      "Workers Cron · 5 phút/lần",
      !!(env?.WORKER_SELF_REFERENCE && process.env.DMF_OPS_TOKEN),
    ],
    ["Hủy nhận thư", "Workers KV", !!env?.UNSUBSCRIBES_KV],
  ] as const;
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Dịch vụ website</h1>
        <p className="mt-1 text-sm text-slate-600">
          Dữ liệu ứng dụng và tài liệu riêng được lưu trong D1 và R2 tại EU. Trang này kiểm tra cấu
          hình, kết nối cơ sở dữ liệu và hàng đợi. Khi mở trang, hệ thống không gửi thư hoặc gọi AI.
        </p>
      </div>
      <section className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 md:grid-cols-3">
        <div>
          <h2 className="text-sm text-slate-500">Hộp thư chung</h2>
          <p className="break-all font-semibold">{teamRecipient() || "Chưa đặt"}</p>
        </div>
        <div>
          <h2 className="text-sm text-slate-500">Yêu cầu hẹn</h2>
          <p className="break-all font-semibold">{teamRecipient(true) || "Chưa đặt"}</p>
          {!process.env.APPOINTMENT_EMAIL?.trim() && (
            <p className="text-xs text-amber-700">Đang dùng hộp thư chung</p>
          )}
        </div>
        <div>
          <h2 className="text-sm text-slate-500">Hàng đợi thông báo</h2>
          <p className={queue.status === "ok" ? "text-green-700" : "text-amber-700"}>
            {queue.pending === null
              ? "Không đọc được hàng đợi"
              : `${queue.pending} chờ · ${queue.failed} lỗi · ${queue.staleSending} quá hạn`}
          </p>
        </div>
      </section>
      <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white px-5">
        {items.map(([name, provider, ready]) => (
          <div key={name} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <dt className="font-medium text-slate-900">
              {name}
              <div className="break-all text-sm font-normal text-slate-500">{provider}</div>
            </dt>
            <dd className={ready ? "text-sm text-green-700" : "text-sm text-amber-700"}>
              {ready ? "Đã cấu hình" : "Cần kiểm tra"}
            </dd>
          </div>
        ))}
      </dl>
      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="font-semibold">Kết nối ngoài Cloudflare</h2>
        <p className="text-sm text-slate-600">
          Zoho nhận thư tại hộp thư chung. GitHub lưu mã và chạy kiểm thử trước khi triển khai.
          Video và bản đồ tải từ Cloudflare. Liên kết YouTube chỉ mở khi người xem bấm vào.
        </p>
        <p className="text-sm text-slate-600">
          Worker chỉ gửi địa chỉ trang công khai đến IndexNow khi có yêu cầu. Không gửi hồ sơ cá
          nhân hoặc nội dung biểu mẫu.
        </p>
        <IndexNowControl />
      </section>
      <div className="flex flex-wrap gap-5 text-sm text-blue-700 underline">
        <Link href="/admin/analytics">Thống kê</Link>
        <Link href="/admin/requests">Hộp thư quản trị</Link>
        {process.env.CF_ACCOUNT_ID && (
          <a
            target="_blank"
            rel="noopener noreferrer"
            href={`https://dash.cloudflare.com/${process.env.CF_ACCOUNT_ID}/workers/services/view/dmf-talents/production/settings`}
          >
            Cấu hình Worker trên Cloudflare
          </a>
        )}
      </div>
    </div>
  );
}
