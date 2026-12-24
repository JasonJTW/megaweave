//* Sends a checked post draft: its new photos go to S3 staging first, then the post itself
import type { Post } from "@/app/types/schema";
import { api } from "@/lib/api";
import {
  toCreatePayload,
  toEditPayload,
  type PostDraft,
} from "@/lib/postDraft";
import { uploadImagesToS3Staging } from "@/services/imageUploadService";
import { compressImagesParallel } from "@/utils/imageProcessor";

async function uploadPhotos(draft: PostDraft): Promise<string[]> {
  if (draft.newImages.length === 0) return [];
  return uploadImagesToS3Staging(
    await compressImagesParallel(draft.newImages, 1200, 1200, 0.85),
  );
}

export async function createPost(
  type: Post["type"],
  draft: PostDraft,
): Promise<void> {
  const body = toCreatePayload(type, draft, await uploadPhotos(draft));
  await api("/api/posts", { method: "POST", body });
}

export async function updatePost(post: Post, draft: PostDraft): Promise<void> {
  const body = toEditPayload(post, draft, await uploadPhotos(draft));
  await api(`/api/posts/${post.public_id}`, { method: "PUT", body });
}
