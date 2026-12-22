import { router } from "expo-router";
import { useState } from "react";
import { Linking } from "react-native";
import { useTranslations } from "use-intl";

import { useToast } from "@/components/toast";
import { useApiErrorMessage, useDisplayName } from "@/i18n/display";
import { useAuth } from "@/lib/auth";
import { startConversation } from "@/lib/chat";
import type { ThreadKey } from "@/lib/comments";
import { mirroredSourceUrl, type Post } from "@/lib/post";

/** Opens the chat with the post's author, with an item picked to ask for. */
export function useOpenWeave(post: Post) {
  const t = useTranslations("Comments");
  const auth = useAuth();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const displayName = useDisplayName();
  const [opening, setOpening] = useState(false);

  async function open(item: ThreadKey) {
    // A Mirrored Post takes no Weaves: the exchange happens on its Source Post.
    const source = mirroredSourceUrl(post);
    if (source) {
      void Linking.openURL(source);
      return;
    }
    if (auth.status !== "signedIn") {
      toast(t("signInToMessage"), "error");
      router.push("/sign-in");
      return;
    }
    if (auth.user.userId === post.user_id) {
      toast(t("cannotMessageSelf"), "error");
      return;
    }
    setOpening(true);
    try {
      const id = await startConversation(post.author_public_id);
      router.push(`/chat/${id}?post=${post.public_id}&item=${item}`);
    } catch (error) {
      const username = displayName(post.username);
      toast(apiErrorMessage(error, t("messageFailed", { username })), "error");
    } finally {
      setOpening(false);
    }
  }

  return { open, opening };
}
