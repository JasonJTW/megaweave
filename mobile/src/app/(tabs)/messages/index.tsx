import { ConversationList } from "@/components/chat/conversation-list";
import { SignedInOnly } from "@/components/chat/signed-in-only";

export default function MessagesScreen() {
  return (
    <SignedInOnly>
      <ConversationList />
    </SignedInOnly>
  );
}
