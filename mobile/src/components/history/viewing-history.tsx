import { router } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import useSWRInfinite from "swr/infinite";
import { useTranslations } from "use-intl";

import { LoadError } from "@/components/chat/load-error";
import {
  CompactPostCard,
  type ViewedPost,
} from "@/components/history/compact-post-card";
import { WebIcon } from "@/components/icons/web-icon";
import { PageHeader } from "@/components/page-header";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import { apiGet } from "@/lib/api";
import { useOnPostsChanged } from "@/lib/post";

type HistoryPage = {
  posts: ViewedPost[];
  pagination: { totalPages: number; totalPosts: number };
};

const PAGE_SIZE = 20;

/** The posts the user looked at, last seen first. The server records the views. */
export function ViewingHistory({ userId }: { userId: number }) {
  const t = useTranslations("History");
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const { data, error, size, setSize, mutate } = useSWRInfinite<HistoryPage>(
    (index: number, previous: HistoryPage | null) =>
      previous && index >= previous.pagination.totalPages
        ? null
        : // The user's id keeps the cached pages of two accounts apart.
          [`/api/posts/history?page=${index + 1}&limit=${PAGE_SIZE}`, userId],
    ([path]: [string, number]) => apiGet<HistoryPage>(path),
    {
      revalidateFirstPage: false,
      revalidateOnMount: true,
      // A post opened from here moves to the top: not under the user's finger.
      revalidateOnFocus: false,
    },
  );
  useOnPostsChanged(() => mutate());
  const [refreshing, setRefreshing] = useState(false);

  const total = data?.at(-1)?.pagination.totalPosts ?? 0;
  const totalPages = data?.at(-1)?.pagination.totalPages ?? 0;
  const loadingMore = data !== undefined && size > data.length && !error;
  // A post seen again while the list was open is on two pages; show it once.
  const posts = [
    ...new Map(
      (data ?? [])
        .flatMap((page) => page.posts)
        .reverse()
        .map((post) => [post.id, post]),
    ).values(),
  ].reverse();

  async function refresh() {
    setRefreshing(true);
    try {
      await mutate();
    } catch (failure) {
      toast(apiErrorMessage(failure, t("loadFailed")), "error");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <View style={styles.screen}>
      <PageHeader>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={styles.title}>
            {t("title")}
          </Text>
          <Text style={styles.subtitle}>
            {total > 0 ? t("viewedCount", { count: total }) : t("subtitle")}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("refreshLabel")}
          accessibilityState={{ disabled: refreshing, busy: refreshing }}
          disabled={refreshing}
          onPress={() => void refresh()}
          style={({ pressed }) => [
            styles.refresh,
            (pressed || refreshing) && { opacity: 0.5 },
          ]}
        >
          <WebIcon name="refresh" color={Brand.gray700} width={16} />
          <Text style={styles.refreshLabel}>{t("refresh")}</Text>
        </Pressable>
      </PageHeader>
      {data ? (
        <FlatList
          testID="history"
          data={posts}
          keyExtractor={(post) => String(post.id)}
          renderItem={({ item }) => (
            <CompactPostCard post={item} onPress={openPost} />
          )}
          refreshing={refreshing}
          onRefresh={refresh}
          onEndReachedThreshold={1}
          onEndReached={() => {
            if (!loadingMore && data.length < totalPages) {
              void setSize(data.length + 1);
            }
          }}
          contentContainerStyle={[
            styles.list,
            { paddingBottom: insets.bottom + 24 },
          ]}
          ListEmptyComponent={<Empty />}
          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator color={Brand.primary} />
            ) : undefined
          }
        />
      ) : (
        <View style={styles.status}>
          {error ? (
            <LoadError error={error} onRetry={() => void mutate()} />
          ) : (
            <ActivityIndicator color={Brand.primary} />
          )}
        </View>
      )}
    </View>
  );
}

const openPost = (post: ViewedPost) => router.push(`/item/${post.public_id}`);

function Empty() {
  const t = useTranslations("History");
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <WebIcon name="clockOutline" color={Brand.forest} width={32} />
      </View>
      <Text style={styles.emptyTitle}>{t("emptyTitle")}</Text>
      <Text style={styles.emptyBody}>{t("emptyBody")}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.dismissTo("/")}
        style={({ pressed }) => [styles.explore, pressed && { opacity: 0.7 }]}
      >
        <WebIcon name="weaving" color={Brand.white} width={16} />
        <Text style={styles.exploreLabel}>{t("explore")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#F5F4F3",
  },
  heading: {
    flex: 1,
    paddingLeft: 4,
  },
  title: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 24,
    color: Brand.forestDark,
  },
  subtitle: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: "#6B7280",
  },
  refresh: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 14,
    backgroundColor: Brand.white,
  },
  refreshLabel: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 14,
    color: Brand.gray700,
  },
  status: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  list: {
    gap: 14,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  empty: {
    alignItems: "center",
    marginTop: 32,
    borderRadius: 24,
    paddingHorizontal: 24,
    paddingVertical: 56,
    backgroundColor: Brand.white,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
    borderRadius: 32,
    backgroundColor: Brand.secondary,
  },
  emptyTitle: {
    marginBottom: 8,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 20,
    color: "#111827",
  },
  emptyBody: {
    marginBottom: 24,
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    color: "#6B7280",
  },
  explore: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 24,
    backgroundColor: Brand.primary,
  },
  exploreLabel: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
    color: Brand.white,
  },
});
