import { router } from "expo-router";
import {
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useLocale, useTranslations } from "use-intl";

import { Brand, DDin } from "@/constants/brand";
import { openWeb } from "@/lib/open-web";
import { canSearchPlaces } from "@/lib/places";

/** Leads to the quote of a Lalamove delivery for a post's item. */
export function DeliveryLink({
  postId,
  weaveId,
  style,
}: {
  postId: string;
  /** The Weave to deliver, when the link belongs to one. */
  weaveId?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTranslations("Lalamove.quotation");
  const locale = useLocale();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() =>
        canSearchPlaces
          ? router.push(
              `/quote/${postId}${weaveId ? `?weaveId=${weaveId}` : ""}`,
            )
          : // On the website's post page, `expand=1` unfolds the quote.
            void openWeb(
              `/item/${postId}?expand=1${weaveId ? `&weaveId=${weaveId}` : ""}`,
              locale,
            )
      }
      style={({ pressed }) => [styles.link, style, pressed && { opacity: 0.6 }]}
    >
      <Text style={styles.title}>{t("headerTitle")}</Text>
      <Text style={styles.action}>{t("expand")}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#FFEDD5",
    backgroundColor: "#FFF7ED",
  },
  title: {
    flexShrink: 1,
    fontFamily: DDin.semibold,
    fontSize: 14,
    color: Brand.gray800,
  },
  action: {
    fontFamily: DDin.medium,
    fontSize: 13,
    color: "#EA580C",
  },
});
