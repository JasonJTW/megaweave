import { StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { DDin } from "@/constants/brand";
import { chatDayLabel } from "@/lib/chat-message";

/** "Today", "Yesterday" or the date, above the first message of a day. */
export function DayLabel({ date }: { date: Date }) {
  const t = useTranslations("Chat");
  const formatter = useFormatter();
  const day = chatDayLabel(date, new Date());
  return (
    <View style={styles.row}>
      <Text style={styles.label}>
        {day === "date"
          ? formatter.dateTime(date, {
              year: "numeric",
              month: "short",
              day: "numeric",
            })
          : t(day)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    marginVertical: 16,
  },
  label: {
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    fontFamily: DDin.regular,
    fontSize: 12,
    textTransform: "uppercase",
    color: "#6B7280",
    backgroundColor: "#F9FAFB",
  },
});
