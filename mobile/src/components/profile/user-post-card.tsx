import { Image } from "expo-image";
import { memo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import type { WebIconName } from "@/components/icons/web-icons";
import { Brand, DDin } from "@/constants/brand";
import { imageUrl, postImageKeys } from "@/lib/images";

export type UserPost = {
  id: number;
  public_id: string;
  title: string;
  type: "share" | "wish" | "commons";
  status: string;
  expires_at?: string | null;
  s3_keys?: string[] | string | null;
};

// One of the user's own posts in the two-column grid (the web's UserPostCard).
export const UserPostCard = memo(function UserPostCard({
  post,
  onPress,
}: {
  post: UserPost;
  onPress: (post: UserPost) => void;
}) {
  const t = useTranslations("Drawer");
  const tApp = useTranslations("App.profile");
  const expired = post.expires_at
    ? new Date(post.expires_at) < new Date()
    : false;
  const hidden = post.status === "inactive";
  const note = hidden ? tApp("hidden") : expired ? t("overdue") : null;
  const ribbon = ribbonIcon(post.type, expired);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[t("postType", { type: post.type }), post.title, note]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onPress(post)}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.8 }]}
    >
      <View style={styles.frame}>
        <PostImage post={post} />
        {note && (
          <View
            style={[
              styles.overlay,
              { backgroundColor: `rgba(0,0,0,${hidden ? 0.6 : 0.5})` },
            ]}
          >
            <Text style={styles.note}>{note}</Text>
          </View>
        )}
      </View>
      {ribbon && (
        <View style={styles.ribbon}>
          <WebIcon name={ribbon} width={50} />
        </View>
      )}
    </Pressable>
  );
});

function ribbonIcon(
  type: UserPost["type"],
  expired: boolean,
): WebIconName | null {
  if (type === "share") return expired ? "shareBadgeExpired" : "shareBadge";
  if (type === "wish") return expired ? "seekBadgeExpired" : "wishBadge";
  return null;
}

// The thumbnail, or the original while the resizer has not made one yet.
function PostImage({ post }: { post: UserPost }) {
  const t = useTranslations("Drawer");
  const [failed, setFailed] = useState<string[]>([]);
  const [key] = postImageKeys(post);
  const source = [imageUrl(key, "thumb"), imageUrl(key, "original")].find(
    (url) => url && !failed.includes(url),
  );

  if (!source) return <Text style={styles.noImage}>{t("noImage")}</Text>;
  return (
    <Image
      source={source}
      style={StyleSheet.absoluteFill}
      contentFit="cover"
      onError={() => setFailed((urls) => [...urls, source])}
    />
  );
}

const styles = StyleSheet.create({
  card: {
    width: 145,
    height: 161,
  },
  frame: {
    flex: 1,
    borderRadius: 24,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.secondary,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  note: {
    fontFamily: DDin.bold,
    fontSize: 14,
    letterSpacing: 1.7,
    color: Brand.white,
  },
  noImage: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.primary75,
  },
  ribbon: {
    position: "absolute",
    right: 12,
    top: -4,
  },
});
