import { Image } from "expo-image";
import { memo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import { imageUrl, postImageKeys } from "@/lib/images";

// The feed's post fields the card shows (server/openapi.yaml Post; the feed joins the
// author and location columns).
export type FeedPost = {
  id: number;
  title: string;
  content: string;
  type: "share" | "wish";
  created_at: string;
  expires_at: string | null;
  view_count: number;
  username?: string | null;
  avatar_url?: string | null;
  s3_keys?: string[] | string | null;
  province?: string | null;
  city?: string | null;
  route?: string | null;
  location_name?: string | null;
  full_address?: string | null;
};

const dateFormat = new Intl.DateTimeFormat("zh-TW", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

// One post in the home feed, laid out like the web's mobile PostCard.
export const PostCard = memo(function PostCard({ post }: { post: FeedPost }) {
  const expired = post.expires_at
    ? new Date(post.expires_at) < new Date()
    : false;
  const [key] = postImageKeys(post);
  const location = locationText(post);

  return (
    <View
      testID={`post-${post.id}`}
      style={[styles.card, expired && { backgroundColor: Brand.secondary }]}
    >
      <View style={styles.imageFrame}>
        <PostImage
          primary={imageUrl(key, "medium")}
          fallback={imageUrl(key, "original")}
          expired={expired}
        />
        {expired && (
          <View style={styles.overlay} pointerEvents="none">
            <Text style={styles.overdue}>已過期</Text>
          </View>
        )}
        <View style={styles.imageFooter}>
          <Avatar name={post.username} url={post.avatar_url} />
          {post.view_count > 0 && (
            <View style={styles.views}>
              <WebIcon name="eyes" width={22} />
              <Text style={styles.viewCount}>{post.view_count}</Text>
            </View>
          )}
        </View>
      </View>

      {/* The type ribbon hangs from the top edge of the image, at its right. */}
      <View style={styles.ribbon} pointerEvents="none">
        <WebIcon
          name={
            post.type === "share"
              ? expired
                ? "shareBadgeExpired"
                : "shareBadge"
              : expired
                ? "seekBadgeExpired"
                : "wishBadge"
          }
          width={50}
        />
      </View>

      <Text style={styles.title} numberOfLines={1}>
        {post.title}
      </Text>
      <View style={styles.body}>
        <Text style={styles.content} numberOfLines={1}>
          {post.content}
        </Text>
        <View style={styles.meta}>
          {location && (
            <View style={styles.metaRow}>
              <WebIcon name="location" color={Brand.primary} width={18} />
              <Text style={styles.metaText} numberOfLines={1}>
                {location}
              </Text>
            </View>
          )}
          {post.expires_at && (
            <View style={styles.metaRow}>
              <WebIcon name="clock" color={Brand.primary} width={18} />
              <Text style={styles.metaText}>
                {dateFormat.format(new Date(post.created_at))} -{" "}
                {dateFormat.format(new Date(post.expires_at))}
              </Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
});

// The medium thumbnail, then the original if the thumbnail isn't there (the resizer may
// not have run yet), then a plain placeholder.
function PostImage({
  primary,
  fallback,
  expired,
}: {
  primary: string | null;
  fallback: string | null;
  expired: boolean;
}) {
  const [source, setSource] = useState(primary);
  const [aspectRatio, setAspectRatio] = useState(4 / 3);

  if (!source) return <View style={styles.placeholder} />;
  return (
    <Image
      source={source}
      style={[{ width: "100%", aspectRatio }, expired && { opacity: 0.7 }]}
      contentFit="cover"
      transition={300}
      onLoad={({ source: loaded }) =>
        loaded.width > 0 && setAspectRatio(loaded.width / loaded.height)
      }
      onError={() => setSource(source === fallback ? null : fallback)}
    />
  );
}

function Avatar({ name, url }: { name?: string | null; url?: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <View style={styles.avatar} accessibilityLabel={name ?? undefined}>
      {url && !failed ? (
        <Image
          source={url}
          style={StyleSheet.absoluteFill}
          onError={() => setFailed(true)}
        />
      ) : (
        <Text style={styles.avatarInitial}>
          {name?.charAt(0).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

// Province, city, then the place name (or the street): the web's buildLocationDisplayParts.
export function locationText(post: FeedPost): string | null {
  const parts: string[] = [];
  for (const value of [
    post.province,
    post.city,
    post.location_name || post.route,
  ]) {
    if (value && !parts.includes(value)) parts.push(value);
  }
  return parts.length > 0 ? parts.join(", ") : post.full_address || null;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Brand.white,
    borderRadius: 30,
    paddingTop: 12,
    paddingBottom: 4,
  },
  imageFrame: {
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 20,
    overflow: "hidden",
  },
  placeholder: {
    height: 184,
    backgroundColor: Brand.primary15,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  overdue: {
    fontFamily: DDin.bold,
    fontSize: 28,
    letterSpacing: 3.4,
    color: Brand.white,
  },
  imageFooter: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 12,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 3,
    borderColor: Brand.white,
    backgroundColor: Brand.primary15,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: Brand.forestDark,
  },
  views: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#7C7C7C",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  viewCount: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.white,
  },
  ribbon: {
    position: "absolute",
    top: 12,
    right: 26,
  },
  title: {
    marginHorizontal: 16,
    fontFamily: DDin.semibold,
    fontSize: 24,
    color: Brand.gray800,
  },
  body: {
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  content: {
    fontFamily: DDin.regular,
    fontSize: 18,
    color: "#000000",
  },
  meta: {
    marginTop: 12,
    gap: 6,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  metaText: {
    flex: 1,
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.gray700,
  },
});
