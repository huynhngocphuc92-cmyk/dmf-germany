import { cloudflareMailEnabled } from "@/lib/cloudflare/services";

export function mailSender() {
  const user = process.env.SMTP_USER?.trim();
  return (
    process.env.SMTP_FROM?.trim() ||
    (user?.includes("@") ? user : process.env.CONTACT_EMAIL?.trim()) ||
    user
  );
}

export function teamRecipient(appointment = false) {
  return (
    (appointment && process.env.APPOINTMENT_EMAIL?.trim()) || process.env.CONTACT_EMAIL?.trim()
  );
}

// Do not forward customer details to a second channel in Cloudflare mode.
export function telegramConfig() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  return !cloudflareMailEnabled() && token && chatId ? { token, chatId } : null;
}
