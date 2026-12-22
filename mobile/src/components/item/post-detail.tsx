import { router } from "expo-router";
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  type HostInstance,
  type ScrollViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFormatter, useLocale, useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { LoadError } from "@/components/chat/load-error";
import { DeliveryLink } from "@/components/delivery-link";
import { WebIcon } from "@/components/icons/web-icon";
import { ScrollByContext } from "@/components/item/above-keyboard";
import { CommentSection } from "@/components/item/comment-section";
import { PostGallery } from "@/components/item/post-gallery";
import { SourceCard } from "@/components/item/source-card";
import { useLike } from "@/components/item/use-like";
import { goBack, PageHeader } from "@/components/page-header";
import { EditPostForm } from "@/components/post-form/post-form";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import {
  useApiErrorMessage,
  useCategoryName,
  useConditionName,
  useDisplayName,
} from "@/i18n/display";
import { ApiError, apiDelete } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { startConversation } from "@/lib/chat";
import { profilePublicId } from "@/lib/chat-message";
import { useRefreshComments } from "@/lib/comments";
import { postImageKeys } from "@/lib/images";
import { webUrl } from "@/lib/open-web";
import {
  isPublicPost,
  locationText,
  postKey,
  postSource,
  postTags,
  usePost,
  usePostsChanged,
  type Post,
} from "@/lib/post";

/** A post's page, laid out like the web's mobile /item/:id. */
export function PostDetail({
  publicId,
  commentId,
}: {
  publicId: string;
  /** The comment a notification leads to: its thread opens, scrolled to it. */
  commentId?: string;
}) {
  const t = useTranslations("PostDetail");
  const { post, error, refresh } = usePost(publicId);
  const isMissing =
    error instanceof ApiError && [400, 404].includes(error.status);

  return (
    <View style={styles.screen}>
      <PageHeader>
        <View style={styles.headerEnd}>
          {post && isPublicPost(post) && <ShareButton post={post} />}
        </View>
      </PageHeader>
      {post ? (
        <LoadedPost post={post} commentId={commentId} onRefresh={refresh} />
      ) : (
        <View style={styles.status}>
          {isMissing ? (
            <Text accessibilityRole="header" style={styles.notFound}>
              {t("notFound")}
            </Text>
          ) : error ? (
            <LoadError error={error} onRetry={() => void refresh()} />
          ) : (
            <ActivityIndicator color={Brand.primary} />
          )}
        </View>
      )}
    </View>
  );
}

function LoadedPost({
  post,
  commentId,
  onRefresh,
}: {
  post: Post;
  commentId?: string;
  onRefresh: () => Promise<unknown>;
}) {
  const formatter = useFormatter();
  const insets = useSafeAreaInsets();
  const auth = useAuth();
  const categoryName = useCategoryName();
  const refreshComments = useRefreshComments(post.id);
  const [pulling, setPulling] = useState(false);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const commentsRef = useRef<HostInstance>(null);
  const scrollY = useRef(0);

  const imageKeys = postImageKeys(post);
  const { body, ...source } = postSource(post);
  const tags = postTags(post);
  const place = locationText(post);
  // The server hides who posted an organisation's item, except from that contact.
  const isMine =
    auth.status === "signedIn" && auth.user.userId === post.user_id;

  /** Puts a view, by its position in the window, near the top of the page. */
  const scrollToWindowY = (y: number) =>
    scrollRef.current?.scrollTo({
      y: Math.max(0, scrollY.current + y - insets.top - 120),
      animated: true,
    });

  const scrollBy = useCallback((distance: number) => {
    scrollRef.current?.scrollTo({
      y: scrollY.current + distance,
      animated: true,
    });
  }, []);

  async function pull() {
    setPulling(true);
    try {
      await Promise.all([onRefresh(), refreshComments()]);
    } finally {
      setPulling(false);
    }
  }

  return (
    <ScrollView
      ref={scrollRef}
      testID="post"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEventThrottle={32}
      onScroll={(event) => {
        scrollY.current = event.nativeEvent.contentOffset.y;
      }}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={pull} />}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: insets.bottom + 24 },
      ]}
    >
      <View style={styles.card}>
        {imageKeys.length > 0 && (
          <View>
            <PostGallery imageKeys={imageKeys}>
              <GalleryBadges post={post} />
            </PostGallery>
            {post.type !== "commons" && (
              <View style={styles.ribbon} pointerEvents="none">
                <WebIcon
                  name={post.type === "share" ? "shareBadge" : "wishBadge"}
                  width={50}
                />
              </View>
            )}
          </View>
        )}
        <Text accessibilityRole="header" style={styles.title}>
          {post.title}
        </Text>
        <View style={styles.row}>
          <Badge>
            {categoryName({
              id: post.category_id,
              name_en: post.category_name_en,
            })}
          </Badge>
        </View>
        <Text style={styles.body} selectable>
          {body}
        </Text>
        <SourceCard source={source} />
        {tags.length > 0 && (
          <View style={styles.tags}>
            {tags.map((tag, i) => (
              <Text key={i} style={styles.tag}>
                #{tag}
              </Text>
            ))}
          </View>
        )}
        {(place !== "" || post.expires_at) && (
          <View style={styles.facts}>
            {place !== "" && <Place text={place} url={post.location_url} />}
            {post.expires_at && (
              <View style={styles.fact}>
                <WebIcon name="clock" color={Brand.primary} width={18} />
                <Text style={styles.factText}>
                  {formatter.dateTime(new Date(post.expires_at), {
                    dateStyle: "long",
                  })}
                </Text>
              </View>
            )}
          </View>
        )}
        <Author post={post} />
        <View style={styles.actions}>
          <LikeButton post={post} />
          <JumpToComments
            onPress={() =>
              commentsRef.current?.measureInWindow((_x, y) =>
                scrollToWindowY(y),
              )
            }
          />
          {isMine ? (
            <OwnerActions post={post} />
          ) : (
            // An organisation is written to about an item, below (ADR 0004).
            post.user_id !== null && <MessageButton post={post} />
          )}
        </View>
        {/* Organisation items are pickup only. */}
        {post.org_id == null && post.lat && post.lng ? (
          <DeliveryLink postId={post.public_id} />
        ) : null}
        <View ref={commentsRef} collapsable={false}>
          <ScrollByContext.Provider value={scrollBy}>
            <CommentSection
              post={post}
              commentId={commentId}
              onCommentFound={scrollToWindowY}
            />
          </ScrollByContext.Provider>
        </View>
      </View>
    </ScrollView>
  );
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{children}</Text>
    </View>
  );
}

function GalleryBadges({ post }: { post: Post }) {
  const t = useTranslations("PostDetail");
  const formatter = useFormatter();
  const condition = useConditionName()(post);
  return (
    <View style={styles.galleryBadges}>
      {post.view_count > 0 ? (
        <View
          accessible
          accessibilityLabel={t("viewCount", { count: post.view_count })}
          style={styles.views}
        >
          <WebIcon name="eyes" width={22} />
          <Text style={styles.viewCount}>
            {formatter.number(post.view_count)}
          </Text>
        </View>
      ) : (
        <View />
      )}
      {condition !== "" && <Badge>{condition}</Badge>}
    </View>
  );
}

function Place({ text, url: link }: { text: string; url?: string | null }) {
  // The post's author sent the link: never let it dial a number or open another app's page.
  const url = link?.startsWith("https://") ? link : null;
  return (
    <Pressable
      accessibilityRole={url ? "link" : undefined}
      disabled={!url}
      // The Google Maps app, when it is installed.
      onPress={() => url && void Linking.openURL(url)}
      style={styles.fact}
    >
      <WebIcon name="location" color={Brand.primary} width={18} />
      <Text style={styles.factText} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

function Author({ post }: { post: Post }) {
  const t = useTranslations("PostDetail");
  const name = useDisplayName()(post.username) || t("userFallback");
  // An organisation has no profile page.
  const profileId = profilePublicId(post.author_public_id);
  return (
    <Pressable
      accessibilityRole={profileId ? "link" : undefined}
      disabled={!profileId}
      onPress={() => router.push(`/profile/${profileId}`)}
      style={({ pressed }) => [styles.author, pressed && { opacity: 0.6 }]}
    >
      <Avatar name={name} url={post.avatar_url} size={50} />
      <Text style={styles.authorName}>{name}</Text>
    </Pressable>
  );
}

function LikeButton({ post }: { post: Post }) {
  const t = useTranslations("PostDetail");
  const formatter = useFormatter();
  const { status } = useAuth();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const like = useLike(post);

  function press() {
    if (status !== "signedIn") {
      toast(t("signInToLike"), "error");
      router.push("/sign-in");
      return;
    }
    like
      .toggle()
      .catch((error) =>
        toast(apiErrorMessage(error, t("likeFailed")), "error"),
      );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("like")}
      accessibilityValue={{ text: String(like.count) }}
      accessibilityState={{ selected: like.liked, disabled: !like.ready }}
      disabled={!like.ready}
      onPress={press}
      style={({ pressed }) => [styles.action, pressed && { opacity: 0.5 }]}
    >
      <WebIcon
        name={like.liked ? "heartFilled" : "heart"}
        color={like.liked ? "#EF4444" : "#6B7280"}
        width={22}
      />
      <Text style={styles.actionText}>{formatter.number(like.count)}</Text>
    </Pressable>
  );
}

function JumpToComments({ onPress }: { onPress: () => void }) {
  const t = useTranslations("PostDetail");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("jumpToComments")}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && { opacity: 0.5 }]}
    >
      <WebIcon name="message" color="#222222" width={20} />
    </Pressable>
  );
}

function MessageButton({ post }: { post: Post }) {
  const t = useTranslations("Chat");
  const tPost = useTranslations("PostDetail");
  const { status } = useAuth();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const displayName = useDisplayName();
  const [loading, setLoading] = useState(false);

  async function open() {
    if (status !== "signedIn") {
      toast(t("signInToMessage"), "error");
      router.push("/sign-in");
      return;
    }
    setLoading(true);
    try {
      const id = await startConversation(post.author_public_id);
      router.push(`/chat/${id}`);
    } catch (error) {
      const username = displayName(post.username) || tPost("userFallback");
      toast(apiErrorMessage(error, t("messageFailed", { username })), "error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: loading, busy: loading }}
      disabled={loading}
      onPress={() => void open()}
      style={({ pressed }) => [
        styles.action,
        (pressed || loading) && { opacity: 0.5 },
      ]}
    >
      <WebIcon name="messageSquare" color="#6B7280" width={18} />
      <Text style={styles.actionLabel}>
        {loading ? t("loading") : t("message")}
      </Text>
    </Pressable>
  );
}

function OwnerActions({ post }: { post: Post }) {
  const t = useTranslations("PostDetail");
  const tComments = useTranslations("Comments");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const postsChanged = usePostsChanged();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    setDeleting(true);
    try {
      await apiDelete(postKey(post.public_id));
    } catch (error) {
      setDeleting(false);
      toast(apiErrorMessage(error, t("deleteFailed")), "error");
      return;
    }
    toast(t("deleted"));
    goBack();
    void postsChanged({ deleted: post.public_id });
  }

  return (
    <View style={styles.ownerActions}>
      <Pressable
        accessibilityRole="button"
        onPress={() => setEditing(true)}
        style={({ pressed }) => [styles.action, pressed && { opacity: 0.5 }]}
      >
        <WebIcon name="edit" color="#6B7280" width={20} />
        <Text style={styles.actionLabel}>{t("edit")}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: deleting, busy: deleting }}
        disabled={deleting}
        onPress={() =>
          Alert.alert(t("deleteConfirm"), undefined, [
            { text: tComments("cancel"), style: "cancel" },
            {
              text: t("delete"),
              style: "destructive",
              onPress: () => void remove(),
            },
          ])
        }
        style={({ pressed }) => [
          styles.action,
          (pressed || deleting) && { opacity: 0.5 },
        ]}
      >
        <WebIcon name="trash" color="#EF4444" width={20} />
        <Text style={[styles.actionLabel, { color: "#EF4444" }]}>
          {t("delete")}
        </Text>
      </Pressable>
      {editing && (
        <EditPostForm
          post={post}
          onClose={() => setEditing(false)}
          onSaved={() => void postsChanged()}
        />
      )}
    </View>
  );
}

// The web first shows a card to screenshot for Instagram; a phone's own share sheet does
// both, and the link brings its preview along.
function ShareButton({ post }: { post: Post }) {
  const t = useTranslations("PostDetail");
  const tItem = useTranslations("Metadata.item");
  const locale = useLocale();
  const toast = useToast();
  const displayName = useDisplayName();

  async function share() {
    const url = webUrl(`/item/${post.public_id}`, locale);
    const title = tItem("title", {
      title: post.title,
      username: displayName(post.username) || t("userFallback"),
      type: tItem("type", { type: post.type }),
    });
    try {
      await Share.share(
        // Android's share sheet takes no URL of its own.
        Platform.OS === "ios"
          ? { url, message: title }
          : { title, message: `${title}\n${url}` },
        { subject: title },
      );
    } catch {
      toast(t("shareFailed"), "error");
    }
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("sharePost")}
      onPress={() => void share()}
      style={({ pressed }) => [styles.share, pressed && { opacity: 0.5 }]}
    >
      <WebIcon name="share2" color="#000000" width={26} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#F5F4F3",
  },
  headerEnd: {
    flex: 1,
    alignItems: "flex-end",
  },
  share: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  status: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  notFound: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 24,
    color: Brand.gray800,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  card: {
    gap: 15,
    padding: 20,
    borderRadius: 30,
    backgroundColor: Brand.white,
  },
  ribbon: {
    position: "absolute",
    top: -4,
    right: 20,
  },
  galleryBadges: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  views: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: "#7C7C7C",
  },
  viewCount: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.white,
  },
  title: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 32,
    lineHeight: 42,
    color: "#111827",
  },
  row: {
    flexDirection: "row",
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 5,
    backgroundColor: "#F5F4F3",
  },
  badgeText: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: "#000000",
  },
  body: {
    fontFamily: DDin.regular,
    fontSize: 16,
    lineHeight: 26,
    color: Brand.gray700,
  },
  tags: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
  },
  tag: {
    overflow: "hidden",
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 2,
    backgroundColor: Brand.secondary,
    fontFamily: DDin.medium,
    fontSize: 16,
    letterSpacing: 0.8,
    color: Brand.forestDark,
  },
  facts: {
    gap: 8,
  },
  fact: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  factText: {
    flex: 1,
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 16,
    lineHeight: 22,
    color: "#111827",
  },
  author: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    padding: 9,
    borderRadius: 34,
    backgroundColor: "#FAFAFA",
  },
  authorName: {
    flex: 1,
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 16,
    color: "#111827",
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: Brand.blue,
  },
  action: {
    minWidth: 44,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 4,
  },
  actionText: {
    fontFamily: DDin.medium,
    fontSize: 15,
    color: "#000000",
  },
  actionLabel: {
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 15,
    color: "#6B7280",
  },
  ownerActions: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
  },
});
