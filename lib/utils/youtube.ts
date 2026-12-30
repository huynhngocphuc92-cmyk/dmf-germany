// Parse legacy video links without loading scripts, thumbnails or players.
export function extractYouTubeVideoId(url: string): string | null {
  if (!url || typeof url !== "string") {
    return null;
  }

  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:") return null;
    let id: string | null = null;
    if (["youtu.be", "www.youtu.be"].includes(parsed.hostname)) id = parsed.pathname.slice(1);
    else if (
      ["youtube.com", "www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com"].includes(
        parsed.hostname
      )
    ) {
      id =
        parsed.pathname === "/watch"
          ? parsed.searchParams.get("v")
          : (/^\/(?:embed|shorts)\/([^/]+)$/.exec(parsed.pathname)?.[1] ?? null);
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) && id !== "dQw4w9WgXcQ" ? id : null;
  } catch {
    return null;
  }
}
