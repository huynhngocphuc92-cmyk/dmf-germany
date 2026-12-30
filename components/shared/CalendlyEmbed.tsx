"use client";
import { APPOINTMENT_URL } from "@/lib/site";
import { Calendar } from "lucide-react";
// Navigation happens only on an explicit click; no third-party widget script is loaded.
export function CalendlyEmbed({
  url = APPOINTMENT_URL,
  text = "Beratungsgespräch anfragen",
  className = "",
}: {
  url?: string;
  text?: string;
  className?: string;
}) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-2 ${className}`}
    >
      <Calendar className="w-4 h-4 shrink-0" />
      {text}
      <span className="sr-only"> (neuer Tab)</span>
    </a>
  );
}
