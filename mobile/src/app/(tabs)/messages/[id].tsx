import { Redirect, router, useLocalSearchParams } from "expo-router";

import { ChatWindow } from "@/components/chat/chat-window";
import { SignedInOnly } from "@/components/chat/signed-in-only";
import { useTabBarInset } from "@/components/chat/tab-bar-inset";

export default function ChatScreen() {
  const { id, highlightWeaveId } = useLocalSearchParams<{
    id: string;
    highlightWeaveId?: string;
  }>();
  const tabBarInset = useTabBarInset();
  const conversationId = Number(id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return <Redirect href="/messages" />;
  }
  return (
    <SignedInOnly>
      <ChatWindow
        key={conversationId}
        conversationId={conversationId}
        highlightWeaveId={highlightWeaveId}
        bottomInset={tabBarInset}
        // Always the list, as on the web, also after a chat opened from another chat.
        onBack={() => router.dismissTo("/messages")}
        onOpenConversation={(id) => router.push(`/messages/${id}`)}
      />
    </SignedInOnly>
  );
}
