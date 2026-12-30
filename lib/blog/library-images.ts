import { getCompiledPostSummaries } from "@/lib/blog/compiled-posts";
import { SITE_URL } from "@/lib/site";
import type { ImageSuggestion } from "@/app/admin/blog-writer/types";

// Only search published DMF covers served by Workers Assets. Search terms stay on the Worker.
export function searchLibraryImages(query: string): ImageSuggestion[] {
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 2)
    ),
  ].slice(0, 12);
  const seen = new Set<string>();
  const results: ImageSuggestion[] = [];
  const ranked = getCompiledPostSummaries()
    .map((post) => {
      const text = `${post.title} ${post.slug} ${post.cover_image}`.toLowerCase();
      return { post, score: words.filter((w) => text.includes(w)).length };
    })
    .sort((a, b) => b.score - a.score);
  for (const { post } of ranked) {
    const src = post.cover_image;
    if (!src || !/^\/images\/[\w/-]+\.(?:jpe?g|webp|png|avif)$/i.test(src) || seen.has(src))
      continue;
    seen.add(src);
    results.push({
      id: post.slug,
      query,
      description: post.title,
      urls: { small: src, regular: src, full: src },
      author: "DMF Talents",
      authorUrl: SITE_URL,
    });
    if (results.length === 12) break;
  }
  return results;
}
