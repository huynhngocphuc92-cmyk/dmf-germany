import { workerBindings } from "@/lib/cloudflare/services";
import { mailSender } from "./routing";

export type MailAddress = string | { name?: string; address: string };

export interface SendMailOptions {
  from: MailAddress;
  to: MailAddress;
  replyTo?: MailAddress;
  subject: string;
  html: string;
  messageId?: string;
}

export interface MailTransporter {
  sendMail(options: SendMailOptions): Promise<{ accepted?: Array<string | { address: string }> }>;
}

function cloudflareAddress(address: MailAddress) {
  if (typeof address === "string") return address.trim();
  const name = address.name?.replace(/[\r\n<>"]/g, "").trim();
  return name ? { email: address.address.trim(), name } : address.address.trim();
}

function cloudflareTransport(): MailTransporter {
  return {
    async sendMail(options) {
      const binding = workerBindings()?.DMF_EMAIL;
      if (!binding?.send) throw new Error("Email binding unavailable");
      const receipt = await binding.send({
        from: cloudflareAddress(options.from),
        to: cloudflareAddress(options.to),
        ...(options.replyTo ? { replyTo: cloudflareAddress(options.replyTo) } : {}),
        subject: options.subject.replace(/[\r\n]+/g, " "),
        html: options.html,
        // Cloudflare sets its own Message-ID. Keep the delivery reference separate.
        ...(options.messageId ? { headers: { "X-DMF-Delivery": options.messageId } } : {}),
      });
      if (!receipt?.messageId) throw new Error("Missing email receipt");
      return { accepted: [options.to] };
    },
  };
}

export function isMailConfigured() {
  return Boolean(workerBindings()?.DMF_EMAIL?.send && mailSender());
}

export function getMailTransporter(): MailTransporter {
  // Fail at send time on a missing binding so the queue can retry.
  return cloudflareTransport();
}
