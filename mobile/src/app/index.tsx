import { router } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import useSWRInfinite from "swr/infinite";

import { CreatePostBar } from "@/components/home/create-post-bar";
import { IconGrid } from "@/components/home/icon-grid";
import { PostCard, type FeedPost } from "@/components/home/post-card";
import { SearchButton } from "@/components/home/search-button";
import { SiteHeader } from "@/components/home/site-header";
import { Snowfall } from "@/components/home/snowfall";
import { Brand, DDin } from "@/constants/brand";
import { activeHolidayTheme } from "@/constants/holiday";
import { BottomTabInset } from "@/constants/theme";
import { apiGet } from "@/lib/api";
import { useAuth } from "@/lib/auth";

// Shape from server/openapi.yaml (#/components/schemas/PostPage)
type FeedPage = { posts: FeedPost[]; pagination: { totalPages: number } };

const PAGE_SIZE = 12;
const SIDE_PADDING = 20;

type Row =
  { kind: "grid" } | { kind: "bar" } | { kind: "post"; post: FeedPost };

const comingSoon = (feature: string) =>
  Alert.alert(`${feature}即將推出`, "App 版還在製作中，可以先到網站使用。");

export default function HomeScreen() {
  const auth = useAuth();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  // The feed is personalised for a signed-in user, so it refetches when the user changes.
  const viewer = auth.status === "signedIn" ? auth.user.userId : null;

  const { data, error, isLoading, size, setSize, mutate } =
    useSWRInfinite<FeedPage>(
      (index, previous: FeedPage | null) => {
        if (previous && index >= previous.pagination.totalPages) return null;
        return [`/api/posts/feed?page=${index + 1}&limit=${PAGE_SIZE}`, viewer];
      },
      ([path]: [string]) => apiGet<FeedPage>(path),
      // Loading another page must not refetch page 1 too (the web feed does the same).
      { revalidateFirstPage: false },
    );
  const [pulling, setPulling] = useState(false);

  // A post can move between pages while they load (the feed re-ranks); show it once.
  const seen = new Set<number>();
  const posts = (data ?? [])
    .flatMap((page) => page.posts)
    .filter((post) => !seen.has(post.id) && seen.add(post.id));
  const rows: Row[] = [
    { kind: "grid" },
    { kind: "bar" },
    ...posts.map((post) => ({ kind: "post" as const, post })),
  ];
  const lastPage = data?.at(-1);
  const hasMore = !lastPage || size < lastPage.pagination.totalPages;

  function createPost() {
    if (auth.status === "signedIn") comingSoon("發文功能");
    else router.navigate("/profile");
  }

  return (
    <View style={styles.screen}>
      <SafeAreaView style={styles.safeArea} edges={["top"]}>
        <SiteHeader
          onFlamePress={() => comingSoon("熱門配對")}
          onProfilePress={() => router.navigate("/profile")}
        />
        <FlatList
          testID="feed"
          data={rows}
          keyExtractor={(row) =>
            row.kind === "post" ? String(row.post.id) : row.kind
          }
          stickyHeaderIndices={[1]}
          contentContainerStyle={{
            paddingBottom: BottomTabInset + insets.bottom + 96,
          }}
          onEndReachedThreshold={1.5}
          onEndReached={() => {
            if (hasMore && !isLoading && !error) void setSize(size + 1);
          }}
          refreshing={pulling}
          onRefresh={async () => {
            setPulling(true);
            try {
              await mutate();
            } finally {
              setPulling(false);
            }
          }}
          renderItem={({ item }) => {
            switch (item.kind) {
              case "grid":
                return (
                  <View style={styles.side}>
                    <IconGrid
                      theme={activeHolidayTheme}
                      tileSize={(width - SIDE_PADDING * 2 - 16) / 2}
                    />
                  </View>
                );
              case "bar":
                return (
                  <View style={styles.barSlot}>
                    <CreatePostBar onPress={createPost} />
                  </View>
                );
              case "post":
                return (
                  <View style={[styles.side, styles.cardSlot]}>
                    <PostCard post={item.post} />
                  </View>
                );
            }
          }}
          ListFooterComponent={
            error ? (
              <Text style={styles.status}>連不到 server，下拉重新整理</Text>
            ) : hasMore ? (
              <ActivityIndicator style={styles.spinner} color={Brand.primary} />
            ) : undefined
          }
        />
      </SafeAreaView>
      {activeHolidayTheme.backgroundEffect === "snow" && <Snowfall />}
      <SearchButton
        onPress={() => comingSoon("搜尋與篩選")}
        bottom={BottomTabInset + insets.bottom + 16}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.primary5,
  },
  safeArea: {
    flex: 1,
  },
  side: {
    paddingHorizontal: SIDE_PADDING,
  },
  barSlot: {
    paddingVertical: 12,
  },
  cardSlot: {
    paddingBottom: 24,
  },
  status: {
    textAlign: "center",
    padding: 24,
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.gray700,
  },
  spinner: {
    padding: 24,
  },
});
