import "server-only";
import { z } from "zod";
import { isD1Configured } from "@/lib/db/d1";
import { getNotificationHealth } from "@/lib/db/intake";
import { telegramConfig, teamRecipient } from "@/lib/email/routing";
import { isMailConfigured } from "@/lib/email/transporter";
import { isNotificationDeliveryEnabled, isPreviewDeploy } from "@/lib/env/runtime";

const count = z.number().int().nonnegative();
const queueSchema = z.object({
  pending: count,
  failed: count,
  staleSending: count,
  exhausted: count,
  oldestPendingSeconds: count,
});

export async function operationsHealth() {
  const configuration = {
    databaseConfigured: isD1Configured(),
    smtpConfigured: isMailConfigured() && Boolean(teamRecipient()),
    telegramConfigured: Boolean(telegramConfig()),
    deliveryEnabled: isNotificationDeliveryEnabled(),
  };
  // Telegram is optional; its absence is informational, not a required-email outage.
  const configured =
    configuration.databaseConfigured &&
    configuration.smtpConfigured &&
    configuration.deliveryEnabled;
  let queue: z.infer<typeof queueSchema> | null = null;
  try {
    if (isPreviewDeploy()) throw new Error("Preview probe disabled");
    const raw = await getNotificationHealth();
    queue = queueSchema.parse(raw);
  } catch {
    /* Missing migration, blocked preview or backend outage is degraded. */
  }
  const notificationOk =
    queue !== null &&
    queue.failed === 0 &&
    queue.staleSending === 0 &&
    queue.exhausted === 0 &&
    queue.oldestPendingSeconds < 900;
  const status = queue && notificationOk && configured ? "ok" : "degraded";
  return {
    status,
    checks: {
      database: { status: queue ? "ok" : "degraded" },
      notifications: {
        status: notificationOk ? "ok" : "degraded",
        ...(queue || {
          pending: null,
          failed: null,
          staleSending: null,
          exhausted: null,
          oldestPendingSeconds: null,
        }),
      },
      configuration: { status: configured ? "ok" : "degraded", ...configuration },
    },
  };
}
