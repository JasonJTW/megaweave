import { router, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  type FlatList,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import useSWRInfinite from "swr/infinite";

import { CreatePostBar } from "@/components/home/create-post-bar";
import { IconGrid } from "@/components/home/icon-grid";
import { PostCard, type FeedPost } from "@/components/home/post-card";
import { SearchButton } from "@/components/home/search-button";
import { SITE_HEADER_HEIGHT, SiteHeader } from "@/components/home/site-header";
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
  const listRef = useRef<FlatList<Row>>(null);
  const navigation = useNavigation();

  // The feed scrolls under the floating header. iOS insets the content so the
  // pull-to-refresh spinner shows below the header; Android pads it instead.
  const headerBottom = insets.top + SITE_HEADER_HEIGHT;
  const topPad = Platform.OS === "ios" ? 0 : headerBottom;
  // The create-post bar is drawn over the list, not in it, so it can stick under the
  // header (a sticky list row would stick under the blur, at the very top). It rides
  // with the content, while a spacer row keeps its place; once it reaches the header
  // it tucks away as the feed scrolls down and comes back as soon as it scrolls up.
  const restY = -headerBottom + topPad;
  const scrollY = useSharedValue(restY);
  const lastY = useSharedValue(restY);
  // How far (0 to the bar's height) the pinned bar has tucked away.
  const tucked = useSharedValue(0);
  const gridHeight = useSharedValue(0);
  const barHeight = useSharedValue(0);
  const [spacerHeight, setSpacerHeight] = useState(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    const y = event.contentOffset.y;
    // Overscroll at either end (bounces, pull-to-refresh) must not move the bar.
    const maxY =
      event.contentSize.height - event.layoutMeasurement.height + topPad;
    if (y <= restY) tucked.value = 0;
    else if (y < maxY) {
      tucked.value = Math.min(
        barHeight.value,
        Math.max(0, tucked.value + y - lastY.value),
      );
    }
    lastY.value = y;
    scrollY.value = y;
  });
  const barStyle = useAnimatedStyle(() => {
    const riding = topPad + gridHeight.value - scrollY.value;
    const y = Math.max(riding, headerBottom - tucked.value);
    // Fade as it slides under the header; once gone, move it off screen so the
    // invisible bar can't catch taps meant for the header.
    const shown = Math.min(
      1,
      Math.max(
        0,
        (y - headerBottom + barHeight.value) / (barHeight.value || 1),
      ),
    );
    return {
      opacity: gridHeight.value > 0 ? shown : 0,
      transform: [{ translateY: shown > 0 ? y : -1000 }],
    };
  });

  // Tapping the home tab while already on it scrolls back to the top, as in iOS apps.
  useEffect(
    () =>
      navigation.addListener("tabPress" as never, () => {
        if (navigation.isFocused()) {
          listRef.current?.scrollToOffset({ offset: restY, animated: true });
        }
      }),
    [navigation, restY],
  );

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
      <Animated.FlatList
        ref={listRef}
        testID="feed"
        data={rows}
        keyExtractor={(row) =>
          row.kind === "post" ? String(row.post.id) : row.kind
        }
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        contentInset={{ top: headerBottom - topPad }}
        contentOffset={{ x: 0, y: -headerBottom + topPad }}
        scrollIndicatorInsets={{ top: headerBottom - topPad }}
        progressViewOffset={headerBottom}
        contentContainerStyle={{
          paddingTop: topPad,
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
                <View
                  style={styles.side}
                  onLayout={(e) => {
                    gridHeight.set(e.nativeEvent.layout.height);
                  }}
                >
                  <IconGrid
                    theme={activeHolidayTheme}
                    tileSize={(width - SIDE_PADDING * 2 - 16) / 2}
                  />
                </View>
              );
            case "bar":
              return <View style={{ height: spacerHeight }} />;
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
      <SiteHeader />
      <Animated.View
        style={[styles.barOverlay, barStyle]}
        onLayout={(e) => {
          barHeight.set(e.nativeEvent.layout.height);
          setSpacerHeight(e.nativeEvent.layout.height);
        }}
      >
        <CreatePostBar onPress={createPost} />
      </Animated.View>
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
  side: {
    paddingHorizontal: SIDE_PADDING,
  },
  barOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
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
