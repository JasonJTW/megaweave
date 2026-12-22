import { router, useLocalSearchParams } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ChatWindow } from "@/components/chat/chat-window";
import { SignedInOnly } from "@/components/chat/signed-in-only";
import { goBack, PageHeader } from "@/components/page-header";
import { Brand } from "@/constants/brand";
import { usePost } from "@/lib/post";

/**
 * A chat opened from a page over the tabs, which going back returns to. With `post` (its
 * public id) and `item` (an item's id, or "all") it opens with those items picked.
 */
export default function ChatOverTabsScreen() {
  const params = useLocalSearchParams<{
    id: string;
    post?: string;
    item?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { post, error } = usePost(params.post, { cached: true });
  const conversationId = Number(params.id);

  return (
    <SignedInOnly header={<PageHeader />}>
      {params.post && !post && !error ? (
        <View style={styles.loading}>
          <ActivityIndicator color={Brand.primary} />
        </View>
      ) : (
        <ChatWindow
          key={conversationId}
          conversationId={conversationId}
          weaving={
            post && {
              post,
              itemId: Number(params.item) || "all",
            }
          }
          bottomInset={insets.bottom}
          onBack={goBack}
          onOpenConversation={(id) => router.push(`/chat/${id}`)}
        />
      )}
    </SignedInOnly>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    justifyContent: "center",
    backgroundColor: Brand.white,
  },
});
