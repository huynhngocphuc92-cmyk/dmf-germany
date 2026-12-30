"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/admin";
import {
  getCompiledPostBySlug,
  getCompiledPublishedPosts,
  mergeWithCompiledPostSummaries,
  mergeWithCompiledPosts,
} from "@/lib/blog/compiled-posts";
import { classifyBlogPost, isNoindexBlogSlug } from "@/lib/blog/seo-taxonomy";
import { invalidateEdgeCachePaths } from "@/lib/cloudflare/edge-worker";
import {
  createAdminPost,
  deleteAdminPost,
  getAdminPostById,
  getPublishedPostBySlug,
  getPublishedPostRedirect,
  listAdminPosts,
  listPublishedPostSummaries,
  listPublishedPosts,
  listPublishedSitemapPosts,
  listRelatedPublishedPostSummaries,
  updateAdminPost,
} from "@/lib/db/posts";
import { deleteAdminImage, uploadAdminImage } from "@/lib/media/admin-images";
import { postFormSchema } from "@/lib/validations/schemas";
import type { BlogPostSummary, Post, PostFormData } from "./types";

export async function getPosts(): Promise<{ data: Post[] | null; error: string | null }> {
  try {
    await requireAdmin();
    const data = await listAdminPosts();
    return { data, error: null };
  } catch (err) {
    console.error("Error in getPosts:", err);
    return { data: null, error: "Failed to fetch posts" };
  }
}

export async function getPublishedPosts(): Promise<{ data: Post[] | null; error: string | null }> {
  try {
    const data = await listPublishedPosts();
    return { data: mergeWithCompiledPosts(data), error: null };
  } catch (err) {
    console.error("Error in getPublishedPosts:", err);
    return { data: null, error: "Failed to fetch posts" };
  }
}

export async function getPublishedPostSummaries(): Promise<{
  data: BlogPostSummary[] | null;
  error: string | null;
}> {
  try {
    const data = await listPublishedPostSummaries();
    return {
      data: mergeWithCompiledPostSummaries(data),
      error: null,
    };
  } catch (err) {
    console.error("Error in getPublishedPostSummaries:", err);
    return { data: null, error: "Failed to fetch posts" };
  }
}

export async function getPublishedSitemapPosts(): Promise<{
  data: Array<{ slug: string; updated_at?: string; created_at?: string }> | null;
  error: string | null;
}> {
  try {
    const dbRows = await listPublishedSitemapPosts();
    const seen = new Set(dbRows.map((row) => row.slug));
    const compiled = getCompiledPublishedPosts()
      .filter((post) => !seen.has(post.slug))
      .map((post) => ({
        slug: post.slug,
        updated_at: post.updated_at,
        created_at: post.created_at,
      }));
    return { data: [...dbRows, ...compiled], error: null };
  } catch (err) {
    console.error("Error in getPublishedSitemapPosts:", err);
    return { data: null, error: "Failed to fetch sitemap posts" };
  }
}

export async function getPostById(
  id: string
): Promise<{ data: Post | null; error: string | null }> {
  try {
    await requireAdmin();
    const data = await getAdminPostById(id);
    if (!data) return { data: null, error: "Post not found" };
    return { data, error: null };
  } catch (err) {
    console.error("Error in getPostById:", err);
    return { data: null, error: "Failed to fetch post" };
  }
}

export async function getPostBySlug(
  slug: string
): Promise<{ data: Post | null; error: string | null }> {
  try {
    const data = await getPublishedPostBySlug(slug);
    if (data) return { data, error: null };
    return { data: getCompiledPostBySlug(slug), error: null };
  } catch (err) {
    console.error("Error in getPostBySlug:", err);
    return { data: null, error: "Failed to fetch post" };
  }
}

export async function createPost(
  formData: PostFormData
): Promise<{ data: Post | null; error: string | null }> {
  try {
    const { user } = await requireAdmin();
    formData = postFormSchema.parse(formData);

    const data = await createAdminPost({
      title: formData.title,
      slug: formData.slug,
      excerpt: formData.excerpt || null,
      content: formData.content,
      cover_image: formData.cover_image || null,
      status: formData.status,
      author_id: user.id,
      meta_title: formData.meta_title || null,
      meta_description: formData.meta_description || null,
    });

    revalidatePath("/admin/posts");
    revalidatePath("/blog", "layout");
    revalidatePath("/sitemap.xml");
    await invalidateEdgeCachePaths([
      "/blog",
      "/sitemap.xml",
      `/blog/${encodeURIComponent(formData.slug)}`,
    ]);

    return { data, error: null };
  } catch (err) {
    console.error("Error in createPost:", err);
    return { data: null, error: err instanceof Error ? err.message : "Failed to create post" };
  }
}

export async function updatePost(
  id: string,
  formData: PostFormData
): Promise<{ data: Post | null; error: string | null }> {
  try {
    await requireAdmin();
    formData = postFormSchema.parse(formData);
    const existingPost = await getAdminPostById(id);

    let published_at = existingPost?.published_at ?? null;
    if (formData.status === "published" && existingPost?.status !== "published") {
      published_at = new Date().toISOString();
    }

    const data = await updateAdminPost(id, {
      title: formData.title,
      slug: formData.slug,
      excerpt: formData.excerpt || null,
      content: formData.content,
      cover_image: formData.cover_image || null,
      status: formData.status,
      published_at,
      meta_title: formData.meta_title || null,
      meta_description: formData.meta_description || null,
    });
    if (!data) return { data: null, error: "Post not found" };

    revalidatePath("/admin/posts");
    revalidatePath("/blog", "layout");
    revalidatePath("/sitemap.xml");
    revalidatePath(`/blog/${formData.slug}`);
    if (existingPost?.slug) revalidatePath(`/blog/${existingPost.slug}`);
    const edgePaths = ["/blog", "/sitemap.xml", `/blog/${encodeURIComponent(formData.slug)}`];
    if (existingPost?.slug) {
      edgePaths.push(`/blog/${encodeURIComponent(existingPost.slug)}`);
    }
    await invalidateEdgeCachePaths(edgePaths);

    return { data, error: null };
  } catch (err) {
    console.error("Error in updatePost:", err);
    return { data: null, error: err instanceof Error ? err.message : "Failed to update post" };
  }
}

export async function deletePost(id: string): Promise<{ error: string | null }> {
  try {
    await requireAdmin();
    const post = await deleteAdminPost(id);
    if (!post) return { error: "Post not found" };

    if (post.cover_image) {
      await deleteAdminImage("covers", post.cover_image).catch(() =>
        console.error("[Media] covers cleanup failed")
      );
    }
    revalidatePath("/admin/posts");
    revalidatePath("/blog", "layout");
    revalidatePath("/sitemap.xml");
    if (post.slug) revalidatePath(`/blog/${post.slug}`);
    const edgePaths = ["/blog", "/sitemap.xml"];
    if (post.slug) edgePaths.push(`/blog/${encodeURIComponent(post.slug)}`);
    await invalidateEdgeCachePaths(edgePaths);

    return { error: null };
  } catch (err) {
    console.error("Error in deletePost:", err);
    return { error: "Failed to delete post" };
  }
}

export async function uploadCoverImage(
  formData: FormData
): Promise<{ url: string | null; error: string | null }> {
  try {
    await requireAdmin();
    const file = formData.get("file") as File;
    if (!file) return { url: null, error: "No file provided" };
    const url = await uploadAdminImage("covers", file);
    return { error: null, url };
  } catch (err) {
    console.error("Error in uploadCoverImage:", err);
    return { url: null, error: "Failed to upload image" };
  }
}

export async function deleteCoverImage(url: string): Promise<{ error: string | null }> {
  try {
    await requireAdmin();
    const removed = await deleteAdminImage("covers", url);
    return { error: removed ? null : "Invalid image URL" };
  } catch (err) {
    console.error("Error in deleteCoverImage:", err);
    return { error: "Failed to delete image" };
  }
}

export async function getRelatedPosts(
  currentSlug: string,
  limit: number = 3
): Promise<{ data: BlogPostSummary[] | null; error: string | null }> {
  try {
    const dbRelated = await listRelatedPublishedPostSummaries(currentSlug, 60);
    const currentCluster = classifyBlogPost(currentSlug).id;
    const merged = mergeWithCompiledPostSummaries(dbRelated).filter(
      (p) => p.slug !== currentSlug && !isNoindexBlogSlug(p.slug)
    );

    const sameCluster: BlogPostSummary[] = [];
    const others: BlogPostSummary[] = [];
    for (const candidate of merged) {
      if (classifyBlogPost(candidate.slug, candidate.title).id === currentCluster) {
        sameCluster.push(candidate);
      } else {
        others.push(candidate);
      }
    }

    return { data: [...sameCluster, ...others].slice(0, limit), error: null };
  } catch (err) {
    console.error("Error in getRelatedPosts:", err);
    return { data: null, error: "Failed to fetch related posts" };
  }
}

export async function getPublishedRedirect(slug: string): Promise<string | null> {
  return getPublishedPostRedirect(slug);
}
