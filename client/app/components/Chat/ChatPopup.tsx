"use client";

import { useRouter } from "@/i18n/navigation";
import React from "react";
import { useTranslations } from "next-intl";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";
import { useAppDispatch, useAppSelector } from "@/app/store/hooks";
import {
  closeChat as closeChatAction,
  draftSet,
  selectConversationId,
  selectDraft,
  selectIsOpen,
  selectOtherUser,
  selectPost,
} from "@/app/store/chatPopupSlice";
import { useUser } from "@/app/contexts/UserContext";
import { ChatWindow } from "./ChatWindow";
import PostInfoCard, { SelectedWeaveItem } from "./PostInfoCard";
import { invalidateWeave, requestWeave } from "@/lib/weave";
import { invitePush } from "@/lib/pushInvitation";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import toast from "react-hot-toast";
import { useSWRConfig } from "swr";
import { signinUrlForCurrentPage } from "@/lib/returnTo";
import { useDisplayName } from "@/hooks/useDisplayName";

export const ChatPopup = () => {
  const { mutate: globalMutate } = useSWRConfig();
  const dispatch = useAppDispatch();
  const isOpen = useAppSelector(selectIsOpen);
  const conversationId = useAppSelector(selectConversationId);
  const otherUser = useAppSelector(selectOtherUser);
  const post = useAppSelector(selectPost);
  const draft = useAppSelector(selectDraft);
  const closeChat = () => dispatch(closeChatAction());
  const { user: currentUser } = useUser();
  const router = useRouter();
  const t = useTranslations("Chat");
  const displayName = useDisplayName();
  const apiErrorMessage = useApiErrorMessage();

  // Weaving 提交邏輯：由 PostInfoCard 回調，在此執行 API 呼叫
  const handleWeavingSubmit = async (
    selectedItems: SelectedWeaveItem[],
    actingUnitId?: number | null,
  ) => {
    if (!currentUser) {
      toast.error(t("signInToRequest"));
      router.push(signinUrlForCurrentPage());
      return;
    }
    if (!post) return;

    if (currentUser.userId === (post.author_user_id ?? post.user_id)) {
      toast.error(t("cannotRequestOwn"));
      return;
    }

    if (selectedItems.length === 0) {
      toast.error(t("selectAtLeastOne"));
      return;
    }

    try {
      const { weaveId } = await requestWeave({
        postId: post.id,
        items: selectedItems.map((it) => ({
          itemId: it.itemId ?? null,
          quantity: it.quantity,
        })),
        actingUnitId,
      });

      // draft is the single source of truth — clearing it collapses the PostInfoCard
      dispatch(draftSet(null));

      if (conversationId) {
        globalMutate(`/api/messages/conversations/${conversationId}`);
      }
      globalMutate("/api/messages/conversations");
      //* 新的 Weave 出現在我的頁面與 Weave 清單（原本讓一個沒有人讀的 key 失效）
      void invalidateWeave(globalMutate, weaveId);

      toast.success(t("requestSent"));
      void invitePush("weaveRequest");
    } catch (err: unknown) {
      console.error("Weaving submit error:", err);
      toast.error(apiErrorMessage(err, t("unexpectedError")));
    }
  };

  return (
    <AnimatePresence>
      {isOpen && otherUser && conversationId && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={closeChat}
            className="fixed inset-0 z-[100]"
          />

          {/* Popup Container */}
          <motion.div
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 25, stiffness: 200 }}
            className="fixed bottom-4 left-4 right-4 z-[101] mx-auto flex h-[65vh] max-w-[500px] flex-col overflow-hidden rounded-[40px] border border-primary-30 shadow-2xl"
          >
            {/* Header */}
            <div className="z-10 flex items-center justify-between bg-white px-8 pb-2 pt-4">
              <h2 className="font-ddin text-[20px] font-bold text-gray-800">
                {displayName(otherUser.username)}
              </h2>
              <button
                onClick={closeChat}
                aria-label={t("close")}
                className="rounded-full p-2 transition-colors hover:bg-gray-100"
              >
                <X className="h-6 w-6 text-megaweave-forest-dark" />
              </button>
            </div>

            {/* PostInfoCard — draft 是唯一的顯示條件，不再需要 pendingItem */}
            {post && draft && (
              <PostInfoCard
                key={post.id}
                post={post}
                user={currentUser}
                onWeavingSubmit={handleWeavingSubmit}
              />
            )}

            {/* ChatWindow — flex-1 佔滿剩餘空間 */}
            <div className="flex-1 overflow-hidden">
              <ChatWindow
                key={conversationId}
                conversationId={conversationId}
                currentUser={currentUser}
                otherUser={otherUser}
                isPopup={true}
              />
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
};
