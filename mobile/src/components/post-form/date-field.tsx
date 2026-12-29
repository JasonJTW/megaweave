import { useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useLocale, useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import {
  monthOf,
  noonOf,
  today,
  weeksOf,
  type Day,
} from "@/components/post-form/expiry-day";
import { Brand, DDin } from "@/constants/brand";

// 5 January 2025 was a Sunday.
const WEEKDAYS = [5, 6, 7, 8, 9, 10, 11].map((date) =>
  noonOf(`2025-01-${String(date).padStart(2, "0")}`),
);

// The expiry date: a button that opens a month calendar under it. Days before today
// can't be picked.
export function DateField({
  value,
  onChange,
  invalid,
}: {
  value: Day | null;
  onChange: (day: Day) => void;
  invalid?: boolean;
}) {
  const t = useTranslations("PostForm");
  const formatter = useFormatter();
  const [open, setOpen] = useState(false);
  const picked =
    value && formatter.dateTime(noonOf(value), { dateStyle: "long" });

  return (
    <View style={styles.field}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          picked ? `${t("expiryDate")}: ${picked}` : t("expiryDate")
        }
        accessibilityState={{ expanded: open }}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(!open);
        }}
        style={[styles.trigger, invalid && styles.invalid]}
      >
        <Text style={[styles.label, !picked && styles.placeholder]}>
          {picked ?? t("expiryDate")}
        </Text>
        <WebIcon name="calendar" color={Brand.primary75} width={18} />
      </Pressable>
      {open && (
        <Calendar
          selected={value}
          onSelect={(day) => {
            onChange(day);
            setOpen(false);
          }}
        />
      )}
    </View>
  );
}

function Calendar({
  selected,
  onSelect,
}: {
  selected: Day | null;
  onSelect: (day: Day) => void;
}) {
  const t = useTranslations("PostForm");
  const formatter = useFormatter();
  // As in the web calendar's date-fns locales.
  const weekStart = useLocale() === "en" ? 0 : 1;
  const [firstDay] = useState(() => today());
  const [month, setMonth] = useState(() => monthOf(selected ?? firstDay));

  return (
    <View style={styles.calendar}>
      <View style={styles.row}>
        <MonthButton
          icon="chevronLeft"
          label={t("previousMonth")}
          disabled={month <= monthOf(firstDay)}
          onPress={() => setMonth(monthOf(month, -1))}
        />
        <Text style={styles.month} accessibilityLiveRegion="polite">
          {formatter.dateTime(noonOf(month), {
            year: "numeric",
            month: "long",
          })}
        </Text>
        <MonthButton
          icon="chevronRight"
          label={t("nextMonth")}
          onPress={() => setMonth(monthOf(month, 1))}
        />
      </View>
      <View style={styles.row} accessibilityElementsHidden>
        {WEEKDAYS.map((_, i) => (
          <Text key={i} style={[styles.cell, styles.weekday]}>
            {formatter.dateTime(WEEKDAYS[(i + weekStart) % 7], {
              weekday: "narrow",
            })}
          </Text>
        ))}
      </View>
      {weeksOf(month, weekStart).map((week, i) => (
        <View key={i} style={styles.row}>
          {week.map((day, column) => {
            if (!day) return <View key={column} style={styles.cell} />;
            const isSelected = day === selected;
            const disabled = day < firstDay;
            return (
              <Pressable
                key={column}
                accessibilityRole="button"
                accessibilityLabel={formatter.dateTime(noonOf(day), {
                  dateStyle: "long",
                })}
                accessibilityState={{ selected: isSelected, disabled }}
                disabled={disabled}
                onPress={() => onSelect(day)}
                style={[styles.cell, isSelected && styles.selected]}
              >
                <Text
                  style={[
                    styles.day,
                    disabled && styles.disabled,
                    isSelected && styles.selectedDay,
                  ]}
                >
                  {Number(day.slice(8))}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function MonthButton({
  icon,
  label,
  disabled = false,
  onPress,
}: {
  icon: "chevronLeft" | "chevronRight";
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.monthButton, disabled && { opacity: 0.3 }]}
    >
      <WebIcon name={icon} color={Brand.primary} width={20} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  field: {
    flex: 1,
  },
  trigger: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: "#C4D0C2",
    borderRadius: 22,
    backgroundColor: Brand.white,
    paddingHorizontal: 14,
  },
  invalid: {
    borderColor: "#EF4444",
  },
  label: {
    fontFamily: DDin.medium,
    fontSize: 18,
    color: Brand.forestDark,
  },
  placeholder: {
    color: Brand.primary75,
  },
  calendar: {
    marginTop: 4,
    padding: 12,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#C4D0C2",
    backgroundColor: Brand.white,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
  },
  month: {
    flex: 1,
    textAlign: "center",
    fontFamily: DDin.semibold,
    fontSize: 18,
    color: Brand.forestDark,
  },
  monthButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  cell: {
    flex: 1,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 20,
  },
  weekday: {
    minHeight: 24,
    textAlign: "center",
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.primary75,
  },
  day: {
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.forestDark,
  },
  disabled: {
    color: Brand.gray300,
  },
  selected: {
    backgroundColor: Brand.primary,
  },
  selectedDay: {
    color: Brand.white,
  },
});
