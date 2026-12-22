import { Redirect, useLocalSearchParams } from "expo-router";

import { ChatWindow } from "@/components/chat/chat-window";
import { SignedInOnly } from "@/components/chat/signed-in-only";

export default function ChatScreen() {
  const { id, highlightWeaveId } = useLocalSearchParams<{
    id: string;
    highlightWeaveId?: string;
  }>();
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
      />
    </SignedInOnly>
  );
}
