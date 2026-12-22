import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { WeaveCard, type ListedWeave } from "@/components/profile/weave-card";
import { Brand, DDin } from "@/constants/brand";

// Past this many, the list scrolls inside a fixed height, as on the web, so the user's
// posts below stay within reach.
const MAX_VISIBLE = 5;
const MAX_HEIGHT = 648;

// The user's exchanges in a section that folds.
export function WeaveList({
  weaves,
  highlightWeaveId,
  onPress,
}: {
  weaves: ListedWeave[];
  /** Shown first and outlined, in an unfolded list. */
  highlightWeaveId?: number;
  onPress: (weave: ListedWeave) => void;
}) {
  const t = useTranslations("Drawer");
  const [expanded, setExpanded] = useState(true);
  const [shownHighlight, setShownHighlight] = useState(highlightWeaveId);
  if (shownHighlight !== highlightWeaveId) {
    setShownHighlight(highlightWeaveId);
    setExpanded(true);
  }
  const isHighlighted = (weave: ListedWeave) => weave.id === highlightWeaveId;
  const cards = [
    ...weaves.filter(isHighlighted),
    ...weaves.filter((weave) => !isHighlighted(weave)),
  ].map((weave) => (
    <WeaveCard
      key={weave.id}
      weave={weave}
      highlighted={isHighlighted(weave)}
      onPress={onPress}
    />
  ));

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((open) => !open)}
        style={styles.header}
      >
        <Text style={styles.title}>{t("weaving")}</Text>
        <View style={expanded && { transform: [{ rotate: "180deg" }] }}>
          <WebIcon name="chevronDown" color={Brand.forestDark} width={20} />
        </View>
      </Pressable>
      {expanded &&
        (weaves.length === 0 ? (
          <Text style={styles.empty}>{t("empty", { kind: "weaving" })}</Text>
        ) : weaves.length > MAX_VISIBLE ? (
          <ScrollView
            nestedScrollEnabled
            style={{ maxHeight: MAX_HEIGHT }}
            contentContainerStyle={styles.list}
          >
            {cards}
          </ScrollView>
        ) : (
          <View style={styles.list}>{cards}</View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    marginVertical: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  title: {
    fontFamily: DDin.bold,
    fontSize: 28,
    lineHeight: 42,
    color: Brand.forestDark,
  },
  empty: {
    paddingVertical: 32,
    textAlign: "center",
    fontFamily: DDin.regular,
    fontSize: 16,
    color: "#6B7280",
  },
  list: {
    gap: 12,
    paddingBottom: 8,
  },
});
