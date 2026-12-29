import { router } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { useAboveKeyboard } from "@/components/item/above-keyboard";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import { useAuth } from "@/lib/auth";
import {
  COMMENT_MAX_LENGTH,
  useAddComment,
  type ThreadKey,
} from "@/lib/comments";

/** Writes a comment, or a reply to one. What failed to send stays in the box. */
export function CommentInput({
  postId,
  thread,
  parentId = null,
  placeholder,
  onSent,
  onCancel,
}: {
  postId: number;
  thread: ThreadKey;
  parentId?: number | null;
  placeholder: string;
  onSent?: () => void;
  /** Also makes it the reply box: it takes the focus at once. */
  onCancel?: () => void;
}) {
  const t = useTranslations("Comments");
  const formatter = useFormatter();
  const auth = useAuth();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const addComment = useAddComment(postId);
  const aboveKeyboard = useAboveKeyboard();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const canSend = !sending && text.trim() !== "";

  if (auth.status !== "signedIn") {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push("/sign-in")}
        style={({ pressed }) => [styles.signIn, pressed && { opacity: 0.6 }]}
      >
        <Text style={styles.signInText}>{t("signInPlaceholder")}</Text>
        <Text style={styles.sendLabel}>{t("logIn")}</Text>
      </Pressable>
    );
  }

  async function send() {
    if (!canSend) return;
    setSending(true);
    try {
      await addComment({ thread, parentId, content: text.trim() });
      setText("");
      onSent?.();
    } catch (error) {
      toast(apiErrorMessage(error, t("submitFailed")), "error");
    } finally {
      setSending(false);
    }
  }

  return (
    <View {...aboveKeyboard.block} style={styles.row}>
      <Avatar
        name={auth.user.username}
        url={auth.user.avatar_url}
        size={onCancel ? 28 : 36}
      />
      <View style={styles.main}>
        <TextInput
          {...aboveKeyboard.input}
          accessibilityLabel={placeholder}
          placeholder={placeholder}
          placeholderTextColor="#6B7280"
          autoFocus={onCancel !== undefined}
          multiline
          editable={!sending}
          maxLength={COMMENT_MAX_LENGTH}
          value={text}
          onChangeText={setText}
          style={[styles.input, { minHeight: onCancel ? 56 : 72 }]}
        />
        <View style={styles.footer}>
          <Text
            style={[
              styles.count,
              text.length >= COMMENT_MAX_LENGTH && styles.countFull,
            ]}
          >
            {t("characterCount", {
              count: formatter.number(text.length),
              max: formatter.number(COMMENT_MAX_LENGTH),
            })}
          </Text>
          {onCancel && (
            <Pressable
              accessibilityRole="button"
              disabled={sending}
              onPress={onCancel}
              style={styles.cancel}
            >
              <Text style={styles.cancelLabel}>{t("cancel")}</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend, busy: sending }}
            disabled={!canSend}
            onPress={() => void send()}
            style={({ pressed }) => [
              styles.send,
              (!canSend || pressed) && { opacity: 0.5 },
            ]}
          >
            <Text style={styles.sendLabel}>
              {sending ? t("submitting") : t("submit")}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 12,
  },
  main: {
    flex: 1,
    gap: 8,
  },
  input: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Brand.gray300,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 8,
    textAlignVertical: "top",
    fontFamily: DDin.regular,
    fontSize: 16,
    color: "#111827",
    backgroundColor: Brand.white,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  count: {
    flex: 1,
    fontFamily: DDin.regular,
    fontSize: 12,
    color: "#6B7280",
  },
  countFull: {
    fontFamily: DDin.bold,
    color: "#EF4444",
  },
  cancel: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  cancelLabel: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: "#4B5563",
  },
  send: {
    minHeight: 36,
    justifyContent: "center",
    borderRadius: 8,
    paddingHorizontal: 16,
    backgroundColor: Brand.primary,
  },
  sendLabel: {
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 14,
    color: Brand.white,
  },
  signIn: {
    minHeight: 44,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    borderRadius: 8,
    paddingHorizontal: 16,
    backgroundColor: Brand.primary,
  },
  signInText: {
    flexShrink: 1,
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.white,
  },
});
