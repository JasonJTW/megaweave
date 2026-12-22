import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTranslations } from "use-intl";

import {
  FoldingSection,
  SectionEmpty,
} from "@/components/profile/folding-section";
import { WeaveCard, type ListedWeave } from "@/components/profile/weave-card";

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
    <FoldingSection
      title={t("weaving")}
      expanded={expanded}
      onToggle={() => setExpanded((open) => !open)}
    >
      {weaves.length === 0 ? (
        <SectionEmpty>{t("empty", { kind: "weaving" })}</SectionEmpty>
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
      )}
    </FoldingSection>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 12,
    paddingBottom: 8,
  },
});
