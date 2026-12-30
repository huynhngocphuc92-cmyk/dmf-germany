"use client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useLanguage } from "@/components/providers/LanguageProvider";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { CONSENT_KEY, decodeConsent } from "@/lib/consent";
const EVENT = "cookieConsentChange";
let memory: string | null = null;
function read() {
  try {
    return localStorage.getItem(CONSENT_KEY);
  } catch {
    return memory;
  }
}
function subscribe(change: () => void) {
  window.addEventListener(EVENT, change);
  window.addEventListener("storage", change);
  return () => {
    window.removeEventListener(EVENT, change);
    window.removeEventListener("storage", change);
  };
}
export function saveConsent(analytics: boolean, externalMedia: boolean) {
  memory = JSON.stringify({ version: 2, analytics, externalMedia, decided: true });
  try {
    localStorage.setItem(CONSENT_KEY, memory);
  } catch {}
  window.dispatchEvent(new Event(EVENT));
}
export function useConsent() {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => decodeConsent(raw), [raw]);
}
export function hasAnalyticsConsent() {
  return typeof window !== "undefined" && decodeConsent(read()).analytics;
}
export function analyticsHeaders(): Record<string, string> {
  return hasAnalyticsConsent() ? { "X-DMF-Analytics": "1" } : {};
}
export function openConsentSettings() {
  window.dispatchEvent(new Event("dmf-open-consent"));
}
const copy = {
  de: {
    title: "Ihre Datenschutzeinstellungen",
    description:
      "Notwendige Funktionen bleiben aktiv. Sie entscheiden, ob wir erfolgreiche Anfragen für unsere Statistik zählen dürfen. Ihre Auswahl können Sie jederzeit im Seitenende ändern.",
    accept: "Statistik erlauben",
    reject: "Nur notwendige",
    privacy: "Datenschutzerklärung",
  },
  en: {
    title: "Your privacy choices",
    description:
      "Essential functions remain active. Choose whether we can count successful requests for analytics. You can change your choice in the footer at any time.",
    accept: "Allow analytics",
    reject: "Necessary only",
    privacy: "Privacy policy",
  },
  vn: {
    title: "Lựa chọn quyền riêng tư",
    description:
      "Chức năng cần thiết luôn hoạt động. Bạn có thể cho phép chúng tôi thống kê số yêu cầu gửi thành công. Có thể thay đổi lựa chọn tại cuối trang bất cứ lúc nào.",
    accept: "Cho phép thống kê",
    reject: "Chỉ cần thiết",
    privacy: "Chính sách bảo mật",
  },
};
function ConsentPanel({ onClose }: { onClose: () => void }) {
  const { lang } = useLanguage();
  const t = copy[lang];
  function save(analytics: boolean) {
    saveConsent(analytics, false);
    onClose();
  }
  const button =
    "min-h-11 rounded-lg border border-primary px-4 py-3 font-semibold text-sm text-primary bg-background hover:bg-secondary";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription className="leading-relaxed">{t.description}</DialogDescription>
        </DialogHeader>
        <Link href="/datenschutz" onClick={onClose} className="text-sm text-primary underline">
          {t.privacy}
        </Link>
        <div className="grid sm:grid-cols-2 gap-3 mt-2">
          <button className={button} onClick={() => save(false)}>
            {t.reject}
          </button>
          <button className={button} onClick={() => save(true)}>
            {t.accept}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
export function CookieConsent() {
  const value = useConsent();
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  );
  const [opened, setOpened] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const open = () => setOpened(true);
    window.addEventListener("dmf-open-consent", open);
    return () => window.removeEventListener("dmf-open-consent", open);
  }, []);
  if (!hydrated || (!opened && (value.decided || dismissed))) return null;
  return (
    <ConsentPanel
      key={`${value.analytics}:${value.externalMedia}`}
      onClose={() => {
        setOpened(false);
        setDismissed(true);
      }}
    />
  );
}
