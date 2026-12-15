//* 貼文的來源資訊（PostDetail 的綠色來源小卡）
import type { Post } from "@/app/types/schema";
import { mirroredSourceUrl } from "@/lib/weave";

export interface PostSource {
  /** 要顯示的內文 */
  body: string;
  author?: string;
  originalUrl?: string;
  hasDisclaimer: boolean;
}

/**
 * 來源資訊：Mirrored Post 由 post_sources 提供（ADR 0015）；
 * 早期以 seed 腳本建立的貼文則從內文 footer 解析，那批貼文下架後即可移除 parsePostContent。
 */
export function postSource(
  post: Pick<Post, "content" | "source_url" | "source_author">,
): PostSource {
  const sourceUrl = mirroredSourceUrl(post);
  if (sourceUrl) {
    return {
      body: post.content,
      author: post.source_author ?? undefined,
      originalUrl: sourceUrl,
      hasDisclaimer: true,
    };
  }
  return parsePostContent(post.content);
}

/** 解析 seeded 貼文 footer，拆出主文與來源資訊 */
function parsePostContent(content: string): PostSource {
  const SEPARATOR = "\n\n---\n";
  const sepIndex = content.indexOf(SEPARATOR);
  if (sepIndex === -1) {
    return { body: content, hasDisclaimer: false };
  }

  const body = content.slice(0, sepIndex);
  const footer = content.slice(sepIndex + SEPARATOR.length);

  const authorMatch = footer.match(/^Author:\s*(.+)$/m);
  const urlMatch = footer.match(/^Original Post:\s*(https?:\/\/\S+)$/m);
  const hasDisclaimer = footer.includes("reposted from Facebook");

  return {
    body,
    author: authorMatch?.[1]?.trim(),
    originalUrl: urlMatch?.[1]?.trim(),
    hasDisclaimer,
  };
}
