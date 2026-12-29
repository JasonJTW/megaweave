import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { FallbackImage } from "@/components/fallback-image";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import { imageUrl, postImageKeys } from "@/lib/images";
import { postTags, type Post } from "@/lib/post";

export type ViewedPost = Pick<
  Post,
  | "id"
  | "public_id"
  | "title"
  | "type"
  | "tags"
  | "expires_at"
  | "likes_count"
  | "s3_keys"
> & { viewed_at?: string | null };

const MAX_TAGS = 3;

const TYPE_ICON = {
  share: { name: "reuse", color: Brand.gold },
  wish: { name: "elf", color: Brand.redDark },
  commons: { name: "commonShare", color: Brand.blue },
} as const;

/** A post in one row (the web's CompactPostCard). */
export const CompactPostCard = memo(function CompactPostCard({
  post,
  onPress,
}: {
  post: ViewedPost;
  onPress: (post: ViewedPost) => void;
}) {
  const t = useTranslations("PostCard");
  const tType = useTranslations("Drawer");
  const formatter = useFormatter();
  const expired = post.expires_at
    ? new Date(post.expires_at) < new Date()
    : false;
  const [key] = postImageKeys(post);
  const type = tType("postType", { type: post.type });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[type, post.title, expired && t("overdue")]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onPress(post)}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.7 }]}
    >
      <View style={styles.thumbnail}>
        <FallbackImage
          sources={[imageUrl(key, "thumb"), imageUrl(key, "original")]}
          placeholder={
            <Text style={styles.initial}>{post.title.charAt(0) || "?"}</Text>
          }
          style={StyleSheet.absoluteFill}
          contentFit="cover"
        />
        {expired && (
          <View style={styles.overlay}>
            <Text style={styles.overdue}>{t("overdue")}</Text>
          </View>
        )}
      </View>
      <View style={styles.main}>
        <Text style={styles.title} numberOfLines={1}>
          {post.title}
        </Text>
        <View style={styles.tags}>
          {postTags(post)
            .slice(0, MAX_TAGS)
            .map((tag, i) => (
              <Text key={i} style={styles.tag} numberOfLines={1}>
                #{tag}
              </Text>
            ))}
        </View>
        <View style={styles.footer}>
          <WebIcon name="heartFilled" color="#46413C" width={14} />
          <Text style={styles.likes}>{formatter.number(post.likes_count)}</Text>
          {post.viewed_at && (
            <Text style={styles.viewedAt}>
              {formatter.dateTime(new Date(post.viewed_at))}
            </Text>
          )}
          <WebIcon {...TYPE_ICON[post.type]} width={20} />
        </View>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    gap: 12,
    borderRadius: 20,
    padding: 10,
    backgroundColor: Brand.white,
  },
  thumbnail: {
    width: 76,
    height: 76,
    borderRadius: 14,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.secondary,
  },
  initial: {
    fontFamily: DDin.bold,
    fontSize: 18,
    color: "#9CA3AF",
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  overdue: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 12,
    letterSpacing: 1,
    color: Brand.white,
  },
  main: {
    flex: 1,
    justifyContent: "space-between",
  },
  title: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
    color: "#111827",
  },
  tags: {
    flexDirection: "row",
    gap: 4,
  },
  tag: {
    flexShrink: 1,
    overflow: "hidden",
    borderRadius: 9,
    paddingHorizontal: 7,
    paddingVertical: 2,
    backgroundColor: Brand.secondary,
    fontFamily: DDin.regular,
    fontSize: 11,
    color: "#6B7280",
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  likes: {
    flex: 1,
    fontFamily: DDin.regular,
    fontSize: 12,
    color: "#46413C",
  },
  viewedAt: {
    marginRight: 4,
    fontFamily: DDin.regular,
    fontSize: 12,
    color: "#6B7280",
  },
});
