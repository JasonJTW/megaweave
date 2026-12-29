import { Alert, Pressable, StyleSheet, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { useToast } from "@/components/toast";
import { Brand } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import type {
  useWeave,
  WeaveCommand,
  WeaveRole,
  WeaveStatus,
  WeaveViewModel,
} from "@/lib/weave";

const ICONS = {
  approve: "accept",
  decline: "cancel",
  withdraw: "cancel",
  confirm: "accept",
  cancel: "cancel",
} as const satisfies Record<WeaveCommand, string>;
const ORDER = Object.keys(ICONS) as WeaveCommand[];

/** The buttons for the commands the server allows, each asking first where it matters. */
export function WeaveActions({
  view,
  role,
  status,
  isProcessing,
  perform,
}: {
  view: WeaveViewModel;
  role: WeaveRole | null;
  status: WeaveStatus | undefined;
} & Pick<ReturnType<typeof useWeave>, "isProcessing" | "perform">) {
  const t = useTranslations("WeaveCard");
  const tApp = useTranslations("App.chat");
  const toast = useToast();
  const errorMessage = useApiErrorMessage();

  if (status !== "requested" && status !== "approved") return null;

  const prompts = {
    approve: null,
    decline: t("prompts.decline"),
    withdraw: t("prompts.withdraw"),
    cancel: t("prompts.cancel"),
    confirm: t(
      role === "receiver"
        ? "prompts.confirmReceipt"
        : "prompts.confirmHandover",
    ),
  };
  const failed = {
    approve: t("toast.approveFailed"),
    decline: t("toast.declineFailed"),
    withdraw: t("toast.withdrawFailed"),
    cancel: t("toast.cancelFailed"),
    confirm: t("toast.confirmFailed"),
  };

  async function run(command: WeaveCommand) {
    try {
      const result = await perform(command);
      if (!result) return;
      const done = {
        approve: t("toast.approved"),
        decline: t("toast.declined"),
        withdraw: t("toast.withdrawn"),
        cancel: t("toast.cancelled"),
        confirm: t(
          result.newStatus === "completed"
            ? "toast.completed"
            : "toast.confirmedWaiting",
        ),
      };
      toast(done[command]);
    } catch (error) {
      toast(errorMessage(error, failed[command]), "error");
    }
  }

  function ask(command: WeaveCommand) {
    const prompt = prompts[command];
    if (!prompt) return void run(command);
    Alert.alert(t(`actions.${command}`), prompt, [
      { text: tApp("promptNo"), style: "cancel" },
      {
        text: tApp("promptYes"),
        style: command === "confirm" ? "default" : "destructive",
        onPress: () => void run(command),
      },
    ]);
  }

  return (
    <View style={styles.actions}>
      {status === "approved" && view.hasIConfirmed && (
        <View accessible accessibilityLabel={t("actions.confirmed")}>
          <WebIcon name="accept" color="#22C55E" width={18} />
        </View>
      )}
      {ORDER.filter((command) => view.actions.has(command)).map((command) => (
        <Pressable
          key={command}
          accessibilityRole="button"
          accessibilityLabel={t(`actions.${command}`)}
          accessibilityState={{ disabled: isProcessing }}
          disabled={isProcessing}
          hitSlop={8}
          onPress={() => ask(command)}
          style={({ pressed }) => (isProcessing || pressed) && { opacity: 0.5 }}
        >
          <WebIcon name={ICONS[command]} color={Brand.forestDark} width={18} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: "row",
    gap: 16,
  },
});
