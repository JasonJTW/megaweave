import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";

/** The text box and send button. A message that fails to send goes back into the box. */
export function Composer({
  disabled,
  onSend,
  bottomInset,
}: {
  /** While it is not known who the chat is with. */
  disabled: boolean;
  onSend: (content: string) => Promise<void>;
  bottomInset: number;
}) {
  const t = useTranslations("Chat");
  const tApp = useTranslations("App.chat");
  const toast = useToast();
  const errorMessage = useApiErrorMessage();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const canSend = !disabled && !sending && text.trim() !== "";

  async function send() {
    if (!canSend) return;
    setSending(true);
    setText("");
    try {
      await onSend(text);
    } catch (error) {
      toast(errorMessage(error, t("sendFailed")), "error");
      // The box stays editable while sending: keep what was typed since.
      setText((typed) => (typed ? `${text}\n${typed}` : text));
    } finally {
      setSending(false);
    }
  }

  return (
    <View style={[styles.bar, { paddingBottom: bottomInset + 12 }]}>
      <TextInput
        accessibilityLabel={t("placeholder")}
        placeholder={t("placeholder")}
        placeholderTextColor="#6B7280"
        value={text}
        onChangeText={setText}
        multiline
        style={styles.input}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tApp("send")}
        accessibilityState={{ disabled: !canSend, busy: sending }}
        disabled={!canSend}
        onPress={() => void send()}
        style={({ pressed }) => [
          styles.button,
          (!canSend || pressed) && { opacity: 0.5 },
        ]}
      >
        {sending ? (
          <ActivityIndicator size="small" color={Brand.white} />
        ) : (
          <WebIcon name="send" color={Brand.white} width={16} />
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
    backgroundColor: Brand.white,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingTop: 9,
    paddingBottom: 9,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    borderRadius: 8,
    fontFamily: DDin.regular,
    fontSize: 16,
    color: "#000000",
  },
  button: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.primary,
  },
});
