import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WeaveCard } from "@/components/chat/weave-card";
import { Brand, DDin } from "@/constants/brand";
import type { HandoverNotice, WeaveStart } from "@/lib/chat-message";

/** The dashed "Start weaving ..." divider. */
export function WeaveBanner({ banner }: { banner: WeaveStart["banner"] }) {
  const t = useTranslations("Chat");
  const { role, itemTitle } = banner;
  return (
    <View style={styles.banner}>
      <View style={styles.dashes} />
      <Text style={styles.bannerText}>
        {itemTitle === null
          ? t("startWeaving", { role })
          : t("startWeavingItem", { role, title: itemTitle })}
      </Text>
      <View style={styles.dashes} />
    </View>
  );
}

/** That divider, and the Weave's card once it exists. */
export function WeaveStartMessage({
  start,
  highlightWeaveId,
}: {
  start: WeaveStart;
  highlightWeaveId?: string;
}) {
  return (
    <View>
      <WeaveBanner banner={start.banner} />
      {start.weaveId !== null && (
        <WeaveCard
          weaveId={start.weaveId}
          start={start}
          highlighted={String(start.weaveId) === highlightWeaveId}
        />
      )}
    </View>
  );
}

/** Another contact of the unit took over; the requester gets a link to the other chat. */
export function HandoverMessage({
  notice,
  onOpenConversation,
}: {
  notice: HandoverNotice;
  onOpenConversation: (id: number) => void;
}) {
  const t = useTranslations("Chat.handover");
  const { kind, title, otherConversationId } = notice;
  return (
    <View style={styles.handover}>
      <Text style={styles.handoverText}>{t(kind, { title })}</Text>
      {otherConversationId !== null && (
        <Pressable
          accessibilityRole="link"
          hitSlop={8}
          onPress={() => onOpenConversation(otherConversationId)}
        >
          <Text style={styles.handoverLink}>
            {t(kind === "movedOut" ? "openNew" : "openPrevious")}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    marginVertical: 8,
    paddingVertical: 16,
  },
  dashes: {
    flex: 1,
    height: 1,
    borderWidth: 0.5,
    borderStyle: "dashed",
    borderColor: Brand.gray300,
  },
  bannerText: {
    maxWidth: "70%",
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
    color: "#9EB098",
  },
  handover: {
    alignItems: "center",
    gap: 4,
    marginVertical: 8,
    paddingVertical: 8,
  },
  handoverText: {
    maxWidth: "80%",
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
    color: "#4B5563",
  },
  handoverLink: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 14,
    color: Brand.primary,
    textDecorationLine: "underline",
  },
});
