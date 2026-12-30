"use client";
import { hasAnalyticsConsent } from "@/components/CookieConsent";

import { useLanguage } from "@/components/providers/LanguageProvider";
import {
  isTurnstileEnabled,
  TurnstileWidget,
  type TurnstileWidgetHandle,
} from "@/components/security/TurnstileWidget";
import { AssetImageWithDebug } from "@/components/ui/AssetImageWithDebug";
import { GERMANY_CONTACT, VIETNAM_OFFICE_CONTACT } from "@/lib/company/contact";
import { useSubmissionKey } from "@/lib/intake/client";
import {
  readContactForm,
  submitContactForm,
  validateContactPhone,
} from "@/lib/contact/native-form";
import { Globe, Loader2, Mail, MapPin, Phone, Send, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";

const appointmentText = {
  de: {
    title: "Beratungstermin anfragen",
    sms: "SMS schreiben",
    call: "Umit Elezov direkt anrufen",
    label: "Wunschtermin und Anliegen *",
    hint: "Wann passt es Ihnen? Bitte nennen Sie Datum, Uhrzeit und Zeitzone.",
    send: "Terminanfrage senden",
    success: "Ihre Anfrage wurde gespeichert. Wir melden uns zur Terminbestätigung.",
  },
  en: {
    title: "Request a consultation",
    sms: "Send a text message",
    call: "Call Umit Elezov directly",
    label: "Preferred time and topic *",
    hint: "Please include a date, time and time zone.",
    send: "Request a consultation",
    success: "Your request has been saved. We’ll contact you to confirm a time.",
  },
  vn: {
    title: "Yêu cầu lịch tư vấn",
    sms: "Nhắn SMS",
    call: "Gọi trực tiếp cho Umit Elezov",
    label: "Thời gian mong muốn và nội dung tư vấn *",
    hint: "Vui lòng ghi ngày, giờ và múi giờ.",
    send: "Gửi yêu cầu hẹn",
    success: "Đã lưu yêu cầu. Chúng tôi sẽ liên hệ để xác nhận lịch hẹn.",
  },
};

interface ContactSectionProps {
  appointment?: boolean;
  repDeImg?: string | null;
  repVnImg?: string | null;
}

export default function ContactSection({
  appointment = false,
  repDeImg = "/images/home/umit-elezov.jpg",
  repVnImg = "/images/home/achim-betticher.jpg",
}: ContactSectionProps = {}) {
  const { lang, t } = useLanguage();
  const booking = appointment ? appointmentText[lang] : null;
  const { forPayload: submissionKey, reset: resetSubmissionKey } = useSubmissionKey();
  const [isSuccess, setIsSuccess] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<TurnstileWidgetHandle>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (submitting.current || !form.reportValidity()) return;
    if (isTurnstileEnabled && !turnstileToken) return;
    const data = readContactForm(new FormData(form), appointment);
    if (data.bot_check) return;

    submitting.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const phoneError = await validateContactPhone(data.phone);
      if (phoneError) {
        const phone = form.elements.namedItem("phone") as HTMLInputElement;
        phone.setCustomValidity(phoneError);
        phone.reportValidity();
        return;
      }
      try {
        await submitContactForm(
          data,
          submissionKey(data),
          turnstileToken || undefined,
          hasAnalyticsConsent()
        );
        setIsSuccess(true);
        form.reset();
      } finally {
        turnstileRef.current?.reset();
        setTurnstileToken("");
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Fehler beim Senden. Bitte versuchen Sie es später noch einmal."
      );
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <section
      id="contact"
      tabIndex={-1}
      className="scroll-mt-32 py-24 bg-slate-50 relative overflow-hidden"
    >
      <div className="container mx-auto px-4 relative z-10">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-12 max-w-6xl mx-auto">
          {/* LEFT COLUMN: THE FORM (Span 2) */}
          <div className="lg:col-span-2 bg-white rounded-2xl shadow-sm border border-slate-100 p-8">
            {booking ? (
              <div className="mb-6">
                <h1 className="text-3xl font-bold mb-3 text-slate-900">{booking.title}</h1>
                <a
                  className="text-blue-700 font-semibold underline"
                  href={GERMANY_CONTACT.phoneHref}
                >
                  {booking.call} · {GERMANY_CONTACT.phone}
                </a>
                <a
                  className="mt-2 block w-fit text-blue-700 font-semibold underline"
                  href={GERMANY_CONTACT.phoneHref.replace("tel:", "sms:")}
                >
                  {booking.sms}
                </a>
              </div>
            ) : (
              <div className="mb-6">
                <h2 className="text-3xl font-bold text-slate-900">{t.contact.title}</h2>
                <Link
                  href="/termin"
                  className="mt-2 inline-block text-blue-700 font-semibold underline"
                >
                  {appointmentText[lang].title}
                </Link>
              </div>
            )}

            {isSuccess ? (
              <div className="bg-emerald-50 text-emerald-700 p-8 rounded-xl text-center">
                <h3 className="text-2xl font-bold mb-2">
                  {lang === "de" ? "Vielen Dank!" : lang === "en" ? "Thank you!" : "Xin cảm ơn!"}
                </h3>
                <p>{booking?.success ?? t.contact.success_message}</p>
                <button
                  onClick={() => {
                    resetSubmissionKey();
                    setIsSuccess(false);
                  }}
                  className="mt-4 text-sm font-bold underline"
                >
                  {lang === "de"
                    ? "Neue Nachricht"
                    : lang === "en"
                      ? "Send another message"
                      : "Gửi tin nhắn mới"}
                </button>
              </div>
            ) : (
              <form onSubmit={onSubmit} className="space-y-6">
                <input type="text" name="bot_check" className="hidden" autoComplete="off" />

                {/* Name & Email */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label htmlFor="contact-name" className="text-sm font-bold text-slate-700">
                      {t.contact.label_name}
                    </label>
                    <input
                      id="contact-name"
                      name="name"
                      maxLength={200}
                      required
                      minLength={2}
                      className="w-full p-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white transition-all outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder={t.contact.placeholder_name}
                    />
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="contact-email" className="text-sm font-bold text-slate-700">
                      {t.contact.label_email}
                    </label>
                    <input
                      id="contact-email"
                      name="email"
                      maxLength={320}
                      required
                      type="email"
                      className="w-full p-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white transition-all outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder={t.contact.placeholder_email}
                    />
                  </div>
                </div>

                {/* Phone & Company */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label htmlFor="contact-phone" className="text-sm font-bold text-slate-700">
                      {lang === "de"
                        ? "Telefon / Mobil"
                        : lang === "en"
                          ? "Phone / Mobile"
                          : "Số điện thoại"}
                    </label>
                    <input
                      id="contact-phone"
                      name="phone"
                      maxLength={50}
                      onInput={(event) => event.currentTarget.setCustomValidity("")}
                      type="tel"
                      className="w-full p-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white transition-all outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder="+49 123 45678"
                    />
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="contact-company" className="text-sm font-bold text-slate-700">
                      {t.contact.label_company}
                    </label>
                    <input
                      id="contact-company"
                      name="company"
                      maxLength={500}
                      className="w-full p-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white transition-all outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder={t.contact.placeholder_company}
                    />
                  </div>
                </div>

                {/* Message */}
                <div className="space-y-2">
                  <label htmlFor="contact-message" className="text-sm font-bold text-slate-700">
                    {booking?.label ?? t.contact.label_message}
                  </label>
                  <textarea
                    id="contact-message"
                    name="message"
                    maxLength={appointment ? 9950 : 10000}
                    required
                    minLength={appointment ? 3 : 10}
                    rows={5}
                    className="w-full p-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white transition-all outline-none focus:ring-2 focus:ring-blue-500"
                    placeholder={booking?.hint ?? t.contact.placeholder_message}
                  />
                </div>

                <div className="space-y-2">
                  <div className="rounded-xl border p-4 border-slate-200 bg-slate-50">
                    <div className="flex items-start gap-3">
                      <input
                        id="contact-privacy"
                        type="checkbox"
                        name="privacy"
                        required
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <label htmlFor="contact-privacy" className="text-sm leading-6 text-slate-700">
                        {lang === "de" ? (
                          <>
                            Ich stimme der Verarbeitung meiner Daten gemäß der{" "}
                            <Link
                              href="/datenschutz"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-semibold text-blue-600 underline underline-offset-4 hover:text-blue-700"
                            >
                              Datenschutzerklärung
                            </Link>{" "}
                            zu. *
                          </>
                        ) : lang === "en" ? (
                          <>
                            I agree to the processing of my data in accordance with the{" "}
                            <Link
                              href="/datenschutz"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-semibold text-blue-600 underline underline-offset-4 hover:text-blue-700"
                            >
                              Privacy Policy
                            </Link>
                            . *
                          </>
                        ) : (
                          <>
                            Tôi đồng ý việc xử lý dữ liệu theo{" "}
                            <Link
                              href="/datenschutz"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-semibold text-blue-600 underline underline-offset-4 hover:text-blue-700"
                            >
                              Chính sách bảo mật
                            </Link>
                            . *
                          </>
                        )}
                      </label>
                    </div>
                  </div>
                </div>

                <TurnstileWidget
                  ref={turnstileRef}
                  action="contact"
                  language={lang}
                  onToken={setTurnstileToken}
                />

                {submitError && (
                  <div role="alert" className="p-3 bg-red-50 text-red-600 text-sm rounded-lg">
                    {submitError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmitting || (isTurnstileEnabled && !turnstileToken)}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-4 rounded-xl transition-all shadow-lg hover:shadow-xl flex items-center justify-center disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <Loader2 className="animate-spin mr-2" size={18} />
                  ) : (
                    <Send className="mr-2" size={18} />
                  )}
                  {booking?.send ?? t.contact.btn_send}
                </button>

                {/* Trust Badges */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-3 text-xs text-slate-500 text-center">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-emerald-600 font-bold">✓</span>
                    <span>100% FEG & § 296a SGB III</span>
                  </div>
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-emerald-600 font-bold">✓</span>
                    <span>
                      {lang === "de"
                        ? "Kostenfreie Erstberatung"
                        : lang === "en"
                          ? "Free Initial Consultation"
                          : "Tư vấn ban đầu miễn phí"}
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-emerald-600 font-bold">✓</span>
                    <span>
                      {lang === "de"
                        ? "Antwort in 24 Stunden"
                        : lang === "en"
                          ? "Response within 24 Hours"
                          : "Phản hồi trong 24 giờ"}
                    </span>
                  </div>
                </div>
              </form>
            )}
          </div>

          {/* RIGHT COLUMN: INFO CARDS */}
          <div className="space-y-6">
            {/* Card 1: Germany */}
            <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 hover:border-blue-200 transition-colors">
              <div className="flex items-center gap-4 pb-4 mb-4 border-b border-slate-100">
                <div className="relative w-16 h-16 rounded-full overflow-hidden border-2 border-blue-100 shadow-sm shrink-0 bg-slate-100">
                  <AssetImageWithDebug
                    src={repDeImg || "/images/home/umit-elezov.jpg"}
                    configKey="home_rep_de_img"
                    alt={GERMANY_CONTACT.name}
                    fill
                    className="object-cover object-top"
                  />
                </div>
                <div className="min-w-0">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 bg-blue-50 px-2.5 py-0.5 rounded-full mb-1">
                    <ShieldCheck size={12} className="shrink-0" />
                    {t.contact.de_office}
                  </span>
                  <h3 className="font-bold text-lg text-slate-900 leading-snug">
                    {t.about.rep_de_name}
                  </h3>
                  <p className="text-xs text-slate-500">{t.about.rep_de_role}</p>
                </div>
              </div>
              <ul className="space-y-3.5 text-sm text-slate-600">
                <li className="flex gap-3 items-center">
                  <Phone size={16} className="text-blue-600 shrink-0" />
                  <a
                    href={GERMANY_CONTACT.phoneHref}
                    className="font-semibold text-slate-800 hover:text-blue-600 transition-colors"
                  >
                    {GERMANY_CONTACT.phone}
                  </a>
                </li>
                <li className="flex gap-3 items-center">
                  <Mail size={16} className="text-slate-400 shrink-0" />
                  <a
                    href={GERMANY_CONTACT.emailHref}
                    className="hover:text-blue-600 transition-colors break-all"
                  >
                    {GERMANY_CONTACT.email}
                  </a>
                </li>
                <li className="flex gap-3 items-center">
                  <MapPin size={16} className="text-slate-400 shrink-0" />
                  <span>{t.contact.de_location}</span>
                </li>
              </ul>
            </div>

            {/* Card 2: Vietnam */}
            <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-100 hover:border-emerald-200 transition-colors">
              <div className="flex items-center gap-4 pb-4 mb-4 border-b border-slate-100">
                <div className="relative w-16 h-16 rounded-full overflow-hidden border-2 border-emerald-100 shadow-sm shrink-0 bg-slate-100">
                  <AssetImageWithDebug
                    src={repVnImg || "/images/home/achim-betticher.jpg"}
                    configKey="home_rep_vn_img"
                    alt={VIETNAM_OFFICE_CONTACT.name}
                    fill
                    className="object-cover object-top"
                  />
                </div>
                <div className="min-w-0">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full mb-1">
                    <ShieldCheck size={12} className="shrink-0" />
                    {t.contact.vn_office}
                  </span>
                  <h3 className="font-bold text-lg text-slate-900 leading-snug">
                    {t.about.rep_vn_name}
                  </h3>
                  <p className="text-xs text-slate-500">{t.about.rep_vn_role}</p>
                </div>
              </div>
              <ul className="space-y-3.5 text-sm text-slate-600">
                <li className="flex gap-3 items-center">
                  <Phone size={16} className="text-emerald-600 shrink-0" />
                  <a
                    href={VIETNAM_OFFICE_CONTACT.phoneHref}
                    className="font-semibold text-slate-800 hover:text-blue-600 transition-colors"
                  >
                    {VIETNAM_OFFICE_CONTACT.phone}
                  </a>
                </li>
                <li className="flex gap-3 items-center">
                  <Mail size={16} className="text-slate-400 shrink-0" />
                  <a
                    href={VIETNAM_OFFICE_CONTACT.representativeEmailHref}
                    className="hover:text-blue-600 transition-colors break-all"
                  >
                    {VIETNAM_OFFICE_CONTACT.representativeEmail}
                  </a>
                </li>
                <li className="flex gap-3 items-center">
                  <Globe size={16} className="text-slate-400 shrink-0" />
                  <a
                    href={VIETNAM_OFFICE_CONTACT.websiteHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-blue-600 transition-colors"
                  >
                    {VIETNAM_OFFICE_CONTACT.website}
                  </a>
                </li>
                <li className="flex gap-3 items-center">
                  <MapPin size={16} className="text-slate-400 shrink-0" />
                  <span>{t.contact.vn_address}</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
