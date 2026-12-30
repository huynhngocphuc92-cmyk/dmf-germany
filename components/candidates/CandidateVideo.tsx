import { ExternalLink } from "lucide-react";
import { useLanguage } from "@/components/providers/LanguageProvider";
import type { CandidateVideoSource } from "@/lib/media/candidate-video";

export function CandidateVideo({
  source,
  code,
  autoPlay = false,
}: {
  source: CandidateVideoSource;
  code: string;
  autoPlay?: boolean;
}) {
  const { lang } = useLanguage();
  if (source.kind === "link") {
    return (
      <a
        href={source.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex min-h-12 items-center justify-center gap-2 rounded-lg bg-slate-100 p-4 text-sm font-semibold text-primary underline"
      >
        {lang === "de"
          ? "Video auf YouTube öffnen"
          : lang === "en"
            ? "Open video on YouTube"
            : "Mở video trên YouTube"}
        <ExternalLink className="size-4" aria-hidden />
      </a>
    );
  }
  return (
    <div className="relative aspect-video overflow-hidden rounded-lg bg-slate-950">
      <video
        src={source.url}
        controls
        autoPlay={autoPlay}
        preload="metadata"
        playsInline
        className="h-full w-full object-contain"
        title={`Vorstellungsvideo – ${code}`}
      />
    </div>
  );
}
