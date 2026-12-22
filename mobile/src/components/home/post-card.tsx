import { Fragment, memo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { FallbackImage } from "@/components/fallback-image";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import { useDisplayName } from "@/i18n/display";
import { imageUrl, postImageKeys } from "@/lib/images";
import { locationParts, type LocationPart } from "@/lib/post";

// The feed's post fields the card shows (server/openapi.yaml Post; the feed joins the
// author and location columns).
export type FeedPost = {
  id: number;
  public_id: string;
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

type Props = {
  post: FeedPost;
  onOpen: (post: FeedPost) => void;
  onPlacePress: (part: LocationPart) => void;
};

// One post in the home feed, laid out like the web's mobile PostCard. Memoised: pass
// stable callbacks.
export const PostCard = memo(function PostCard({
  post,
  onOpen,
  onPlacePress,
}: Props) {
  const t = useTranslations("PostCard");
  const formatter = useFormatter();
  const displayName = useDisplayName();
  const expired = post.expires_at
    ? new Date(post.expires_at) < new Date()
    : false;
  const [key] = postImageKeys(post);
  const places = locationParts(post);
  const open = () => onOpen(post);

  return (
    // Not one accessible element, or a screen reader could not reach the places inside;
    // the title is the link.
    <Pressable
      accessible={false}
      onPress={open}
      testID={`post-${post.id}`}
      style={[styles.card, expired && { backgroundColor: Brand.secondary }]}
    >
      <View style={styles.imageFrame}>
        <PostImage
          sources={[imageUrl(key, "medium"), imageUrl(key, "original")]}
          expired={expired}
        />
        {expired && (
          <View style={styles.overlay} pointerEvents="none">
            <Text style={styles.overdue}>{t("overdue")}</Text>
          </View>
        )}
        <View style={styles.imageFooter}>
          <Avatar
            name={displayName(post.username)}
            url={post.avatar_url}
            style={styles.avatar}
          />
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

      <Text
        accessibilityRole="link"
        onPress={open}
        style={styles.title}
        numberOfLines={1}
      >
        {post.title}
      </Text>
      <View style={styles.body}>
        <Text style={styles.content} numberOfLines={1}>
          {post.content}
        </Text>
        <View style={styles.meta}>
          {(places.length > 0 || post.full_address) && (
            <View style={styles.metaRow}>
              <WebIcon name="location" color={Brand.primary} width={18} />
              <Text style={styles.metaText} numberOfLines={1}>
                {places.length === 0
                  ? post.full_address
                  : places.map((place, i) => (
                      <Fragment key={place.field}>
                        {i > 0 && ", "}
                        <Text
                          accessibilityRole="link"
                          onPress={() => onPlacePress(place)}
                        >
                          {place.value}
                        </Text>
                      </Fragment>
                    ))}
              </Text>
            </View>
          )}
          {post.expires_at && (
            <View style={styles.metaRow}>
              <WebIcon name="clock" color={Brand.primary} width={18} />
              <Text style={styles.metaText}>
                {formatter.dateTime(new Date(post.created_at))} -{" "}
                {formatter.dateTime(new Date(post.expires_at))}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
});

function PostImage({
  sources,
  expired,
}: {
  sources: (string | null)[];
  expired: boolean;
}) {
  const [aspectRatio, setAspectRatio] = useState(4 / 3);
  return (
    <FallbackImage
      sources={sources}
      placeholder={<View style={styles.placeholder} />}
      style={[{ width: "100%", aspectRatio }, expired && { opacity: 0.7 }]}
      contentFit="cover"
      transition={300}
      onLoad={({ source: loaded }) =>
        loaded.width > 0 && setAspectRatio(loaded.width / loaded.height)
      }
    />
  );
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
    borderWidth: 3,
    borderColor: Brand.white,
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
