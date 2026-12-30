import { extractYouTubeVideoId } from "@/lib/utils/youtube";

export type CandidateVideoSource = { kind: "r2"; url: string } | { kind: "link"; url: string };

// Never turn a private portal reference, signed URL, or arbitrary MP4 into a public embed.
export function candidateVideoSource(raw?: string | null): CandidateVideoSource | null {
  const value = raw?.trim();
  if (!value) return null;
  const youtube = extractYouTubeVideoId(value);
  if (youtube) return { kind: "link", url: "https://www.youtube.com/watch?v=" + youtube };

  try {
    const origin = "https://media.dmf-talents.de";
    if (!value.startsWith("/candidates/videos/") && !value.startsWith(origin + "/")) return null;
    const url = new URL(value, origin);
    if (
      url.origin !== origin ||
      url.search ||
      url.hash ||
      !url.pathname.startsWith("/candidates/videos/") ||
      !/\.(mp4|webm)$/i.test(url.pathname)
    )
      return null;
    return { kind: "r2", url: url.href };
  } catch {
    return null;
  }
}
