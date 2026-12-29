import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import type { WebIconName } from "@/components/icons/web-icons";
import { Brand, DDin } from "@/constants/brand";

// What the delivery pages are made of, in the web's orange.

export const Orange = {
  main: "#EA580C",
  button: "#F97316",
  dark: "#9A3412",
  line: "#FED7AA",
  tint: "#FFF7ED",
} as const;

const TEST_CARD = { card: "4311-9522-2222-2222", cvv: "222" };

/** ECPay and Lalamove are connected to their test environments. */
export function SandboxNotice({ showCard = false }: { showCard?: boolean }) {
  const t = useTranslations("SandboxNotice");
  return (
    <View style={styles.notice}>
      <Text style={[styles.noticeText, { fontFamily: DDin.semibold }]}>
        {t("title")}
      </Text>
      <Text style={styles.noticeText}>{t("body")}</Text>
      {showCard && (
        <Text style={styles.noticeText} selectable>
          {t("testCard", TEST_CARD)}
        </Text>
      )}
    </View>
  );
}

export function Panel({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.panel}>
      {title !== undefined && (
        <Text accessibilityRole="header" style={styles.panelTitle}>
          {title}
        </Text>
      )}
      {children}
    </View>
  );
}

export function ActionButton({
  label,
  icon,
  onPress,
  kind = "primary",
  disabled = false,
  busy = false,
}: {
  label: string;
  icon?: WebIconName;
  onPress: () => void;
  kind?: "primary" | "pay" | "plain" | "danger";
  disabled?: boolean;
  busy?: boolean;
}) {
  const { background, color, border } = BUTTONS[kind];
  const blocked = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked, busy }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: background, borderColor: border ?? background },
        (pressed || blocked) && { opacity: 0.5 },
      ]}
    >
      {icon && <WebIcon name={icon} color={color} width={18} />}
      <Text style={[styles.buttonLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

const BUTTONS: Record<
  "primary" | "pay" | "plain" | "danger",
  { background: string; color: string; border?: string }
> = {
  primary: { background: Orange.main, color: Brand.white },
  pay: { background: "#15803D", color: Brand.white },
  plain: {
    background: Brand.white,
    color: Brand.gray700,
    border: Brand.gray300,
  },
  danger: { background: "#FFF1F2", color: "#BE123C", border: "#FECDD3" },
};

/** "Base fare ... NT$ 75". */
export function FareRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fareRow}>
      <Text style={styles.fareText}>{label}</Text>
      <Text style={styles.fareText}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    gap: 4,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#FDE68A",
    padding: 14,
    backgroundColor: "#FFFBEB",
  },
  noticeText: {
    fontFamily: DDin.regular,
    fontSize: 13,
    lineHeight: 19,
    color: "#92400E",
  },
  panel: {
    gap: 12,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    padding: 16,
    backgroundColor: Brand.white,
  },
  panelTitle: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
    color: "#111827",
  },
  button: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  buttonLabel: {
    flexShrink: 1,
    textAlign: "center",
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
  },
  fareRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
  },
  fareText: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: "#4B5563",
  },
});
