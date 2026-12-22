import { router, useNavigation } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  type FlatList,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocale, useTranslations } from "use-intl";

import { CreatePostBar } from "@/components/home/create-post-bar";
import { FilterBadges } from "@/components/home/filter-badges";
import { IconGrid } from "@/components/home/icon-grid";
import { PostCard, type FeedPost } from "@/components/home/post-card";
import { SearchButton } from "@/components/home/search-button";
import { SearchPanel } from "@/components/home/search-panel";
import { SITE_HEADER_HEIGHT, SiteHeader } from "@/components/home/site-header";
import { Snowfall } from "@/components/home/snowfall";
import { useFeed } from "@/components/home/use-feed";
import {
  useFeedFilters,
  type PostType,
} from "@/components/home/use-feed-filters";
import { useTuckingBar } from "@/components/home/use-tucking-bar";
import { PostForm } from "@/components/post-form/post-form";
import { Brand, DDin } from "@/constants/brand";
import { activeHolidayTheme } from "@/constants/holiday";
import { BottomTabInset } from "@/constants/theme";
import { useApiErrorMessage } from "@/i18n/display";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { openWeb } from "@/lib/open-web";

const SIDE_PADDING = 20;
const SEARCH_BUTTON_HEIGHT = 60;

type Row =
  | { kind: "grid" }
  | { kind: "bar" }
  | { kind: "switching" }
  | { kind: "post"; post: FeedPost };

export default function HomeScreen() {
  const auth = useAuth();
  const locale = useLocale();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const filters = useFeedFilters();
  const feed = useFeed(filters.query, filters.hideOverdue);
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState<PostType | null>(null);
  const [pulling, setPulling] = useState(false);
  const listRef = useRef<FlatList<Row>>(null);
  const navigation = useNavigation();

  // The feed scrolls under the floating header. iOS insets the content so the
  // pull-to-refresh spinner shows below the header; Android pads it instead.
  const headerBottom = insets.top + SITE_HEADER_HEIGHT;
  const topPad = Platform.OS === "ios" ? 0 : headerBottom;
  const bar = useTuckingBar({ headerBottom, topPad });
  const { restY, offsetBackToFeedTop } = bar;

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

  // A changed filter shows its result from the first post.
  const filterKey = `${filters.query}|${filters.hideOverdue}`;
  const shownFilterKey = useRef(filterKey);
  useEffect(() => {
    if (shownFilterKey.current === filterKey) return;
    shownFilterKey.current = filterKey;
    const offset = offsetBackToFeedTop();
    if (offset !== null) {
      listRef.current?.scrollToOffset({ offset, animated: true });
    }
  }, [filterKey, offsetBackToFeedTop]);

  const openPost = useCallback(
    (post: FeedPost) => {
      openWeb(`/item/${post.public_id}`, locale).catch((error) =>
        console.warn("Could not open the post", error),
      );
    },
    [locale],
  );

  const rows: Row[] = [
    { kind: "grid" },
    { kind: "bar" },
    ...(feed.switching ? [{ kind: "switching" as const }] : []),
    ...feed.posts.map((post) => ({ kind: "post" as const, post })),
  ];
  const floatingBottom = BottomTabInset + insets.bottom + 16;

  return (
    <View style={styles.screen}>
      <Animated.FlatList
        ref={listRef}
        testID="feed"
        data={rows}
        keyExtractor={(row) =>
          row.kind === "post" ? String(row.post.id) : row.kind
        }
        onScroll={bar.onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        contentInset={{ top: headerBottom - topPad }}
        contentOffset={{ x: 0, y: restY }}
        scrollIndicatorInsets={{ top: headerBottom - topPad }}
        progressViewOffset={headerBottom}
        contentContainerStyle={{
          paddingTop: topPad,
          paddingBottom: BottomTabInset + insets.bottom + 96,
        }}
        onEndReachedThreshold={1.5}
        onEndReached={feed.loadMore}
        refreshing={pulling}
        onRefresh={async () => {
          setPulling(true);
          try {
            await feed.refresh();
          } finally {
            setPulling(false);
          }
        }}
        renderItem={({ item }) => {
          switch (item.kind) {
            case "grid":
              return (
                <View style={styles.side} onLayout={bar.onAboveLayout}>
                  <IconGrid
                    theme={activeHolidayTheme}
                    tileSize={(width - SIDE_PADDING * 2 - 16) / 2}
                  />
                </View>
              );
            case "bar":
              return <View style={{ height: bar.spacerHeight }} />;
            case "switching":
              return <Spinner />;
            case "post":
              return (
                <View style={[styles.side, styles.cardSlot]}>
                  <PostCard
                    post={item.post}
                    onOpen={openPost}
                    onPlacePress={filters.pickPlace}
                  />
                </View>
              );
          }
        }}
        ListFooterComponent={<FeedFooter feed={feed} />}
      />
      <SiteHeader />
      <Animated.View
        style={[styles.barOverlay, bar.barStyle]}
        pointerEvents="box-none"
        onLayout={bar.onBarLayout}
      >
        <CreatePostBar
          onPress={(type) => {
            if (auth.status === "signedIn") setCreating(type);
            else router.navigate("/profile");
          }}
        >
          <FilterBadges filters={filters} />
        </CreatePostBar>
      </Animated.View>
      {activeHolidayTheme.backgroundEffect === "snow" && <Snowfall />}
      <SearchButton
        onPress={() => setSearching(true)}
        bottom={floatingBottom}
      />
      <SearchPanel
        visible={searching}
        onClose={() => setSearching(false)}
        bottom={floatingBottom + SEARCH_BUTTON_HEIGHT + 8}
        filters={filters}
      />
      {creating && (
        <PostForm
          type={creating}
          onClose={() => setCreating(null)}
          onCreated={() => void feed.refresh()}
        />
      )}
    </View>
  );
}

const Spinner = () => (
  <ActivityIndicator
    testID="feed-spinner"
    style={styles.spinner}
    color={Brand.primary}
  />
);

// What follows the last card: more on the way, why there is nothing, or nothing at all.
function FeedFooter({ feed }: { feed: ReturnType<typeof useFeed> }) {
  const t = useTranslations("App");
  const apiErrorMessage = useApiErrorMessage();

  if (feed.error) {
    return (
      <Text style={styles.status}>
        {feed.error instanceof ApiError
          ? apiErrorMessage(feed.error)
          : t("refreshHint")}
      </Text>
    );
  }
  if (feed.loading) return <Spinner />;
  if (feed.posts.length === 0 && !feed.switching) {
    return <Text style={styles.status}>{t("home.empty")}</Text>;
  }
  return null;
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
