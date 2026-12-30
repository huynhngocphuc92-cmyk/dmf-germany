import "server-only";
import {
  DbConstraintError,
  type D1PreparedStatementLike,
  getD1,
  newUuid,
  nowIso,
  requireD1,
} from "./d1";
import type { BlogPostSummary, Post } from "@/app/admin/posts/types";

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SUMMARY_COLS =
  "id, created_at, updated_at, title, slug, excerpt, cover_image, status, published_at, meta_title, meta_description";

function validateSlug(slug: string) {
  if (!slug || slug.length > 200 || !SLUG_RE.test(slug)) {
    throw new DbConstraintError("23514", "Invalid blog slug");
  }
}

export async function listAdminPosts(): Promise<Post[]> {
  const db = requireD1();
  const { results } = await db.prepare("SELECT * FROM posts ORDER BY created_at DESC").all<Post>();
  return results ?? [];
}

export async function listPublishedPosts(): Promise<Post[]> {
  const db = getD1();
  if (!db) return [];
  const { results } = await db
    .prepare("SELECT * FROM posts WHERE status = 'published' ORDER BY published_at DESC")
    .all<Post>();
  return results ?? [];
}

export async function listPublishedPostSummaries(): Promise<BlogPostSummary[]> {
  const db = getD1();
  if (!db) return [];
  const { results } = await db
    .prepare(
      `SELECT ${SUMMARY_COLS} FROM posts WHERE status = 'published' ORDER BY published_at DESC`
    )
    .all<BlogPostSummary>();
  return results ?? [];
}

export async function listPublishedSitemapPosts(): Promise<
  Array<{ slug: string; updated_at?: string; created_at?: string }>
> {
  const db = getD1();
  if (!db) return [];
  const { results } = await db
    .prepare(
      "SELECT slug, updated_at, created_at FROM posts WHERE status = 'published' ORDER BY published_at DESC"
    )
    .all<{ slug: string; updated_at?: string; created_at?: string }>();
  return results ?? [];
}

export async function listRelatedPublishedPostSummaries(
  excludeSlug: string,
  limit = 60
): Promise<BlogPostSummary[]> {
  const db = getD1();
  if (!db) return [];
  const { results } = await db
    .prepare(
      `SELECT ${SUMMARY_COLS} FROM posts WHERE status = 'published' AND slug <> ? ORDER BY published_at DESC LIMIT ?`
    )
    .bind(excludeSlug, limit)
    .all<BlogPostSummary>();
  return results ?? [];
}

export async function getAdminPostById(id: string): Promise<Post | null> {
  const db = requireD1();
  return db.prepare("SELECT * FROM posts WHERE id = ? LIMIT 1").bind(id).first<Post>();
}

export async function getPublishedPostBySlug(slug: string): Promise<Post | null> {
  const db = getD1();
  if (!db) return null;
  return db
    .prepare("SELECT * FROM posts WHERE slug = ? AND status = 'published' LIMIT 1")
    .bind(slug)
    .first<Post>();
}

export async function createAdminPost(input: {
  title: string;
  slug: string;
  excerpt: string | null;
  content: string;
  cover_image: string | null;
  status: string;
  author_id: string | null;
  meta_title: string | null;
  meta_description: string | null;
}): Promise<Post> {
  validateSlug(input.slug);
  const db = requireD1();

  // Check if slug belongs to a previous publication redirect.
  const redirectOwner = await db
    .prepare("SELECT post_id FROM post_slug_redirects WHERE slug = ?")
    .bind(input.slug)
    .first<{ post_id: string }>();
  if (redirectOwner) {
    throw new DbConstraintError("23505", "This slug belongs to a previous publication");
  }

  const id = newUuid();
  const ts = nowIso();
  const publishedAt = input.status === "published" ? ts : null;

  const row = await db
    .prepare(
      `INSERT INTO posts (
        id, created_at, updated_at, title, slug, excerpt, content, cover_image,
        status, published_at, author_id, meta_title, meta_description
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *`
    )
    .bind(
      id,
      ts,
      ts,
      input.title,
      input.slug,
      input.excerpt,
      input.content,
      input.cover_image,
      input.status,
      publishedAt,
      input.author_id,
      input.meta_title,
      input.meta_description
    )
    .first<Post>();
  if (!row) throw new Error("Failed to create post");
  return row;
}

export async function updateAdminPost(
  id: string,
  input: {
    title: string;
    slug: string;
    excerpt: string | null;
    content: string;
    cover_image: string | null;
    status: string;
    published_at: string | null;
    meta_title: string | null;
    meta_description: string | null;
  }
): Promise<Post | null> {
  validateSlug(input.slug);
  const db = requireD1();
  const existing = await getAdminPostById(id);
  if (!existing) return null;

  const ts = nowIso();
  const slugChanged = input.slug !== existing.slug;
  const statements: D1PreparedStatementLike[] = [];

  if (slugChanged) {
    const redirectOwner = await db
      .prepare("SELECT post_id FROM post_slug_redirects WHERE slug = ? AND post_id <> ?")
      .bind(input.slug, id)
      .first<{ post_id: string }>();
    if (redirectOwner) {
      throw new DbConstraintError("23505", "This slug belongs to a previous publication");
    }
    statements.push(
      db
        .prepare("DELETE FROM post_slug_redirects WHERE slug = ? AND post_id = ?")
        .bind(input.slug, id)
    );
    if (existing.status === "published" || existing.published_at) {
      statements.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO post_slug_redirects (slug, post_id, created_at) VALUES (?, ?, ?)"
          )
          .bind(existing.slug, id, ts)
      );
    }
  }

  statements.push(
    db
      .prepare(
        `UPDATE posts
         SET title = ?, slug = ?, excerpt = ?, content = ?, cover_image = ?,
             status = ?, published_at = ?, meta_title = ?, meta_description = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(
        input.title,
        input.slug,
        input.excerpt,
        input.content,
        input.cover_image,
        input.status,
        input.published_at,
        input.meta_title,
        input.meta_description,
        ts,
        id
      )
  );

  await db.batch(statements);
  return getAdminPostById(id);
}

export async function deleteAdminPost(id: string): Promise<Post | null> {
  const db = requireD1();
  const existing = await getAdminPostById(id);
  if (!existing) return null;
  await db.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
  return existing;
}

/** Resolve directly to the current published slug so repeated renames never form chains. */
export async function getPublishedPostRedirect(slug: string): Promise<string | null> {
  const db = getD1();
  if (!db) return null;
  const row = await db
    .prepare(
      `SELECT p.slug AS target_slug
       FROM post_slug_redirects r
       INNER JOIN posts p ON p.id = r.post_id
       WHERE r.slug = ? AND p.status = 'published'
       LIMIT 1`
    )
    .bind(slug)
    .first<{ target_slug: string }>();
  if (!row?.target_slug || row.target_slug === slug) return null;
  return row.target_slug;
}
