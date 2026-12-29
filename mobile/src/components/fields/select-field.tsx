import { useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

export type SelectOption = {
  value: number;
  label: string;
  /** Longer text for the list; the closed field shows `label`. */
  detail?: string;
};

type Props = {
  placeholder: string;
  value: number | null;
  /** Empty while they load. */
  options: SelectOption[];
  onChange: (value: number | null) => void;
  /** Adds a last row that picks nothing. */
  clearLabel?: string;
  invalid?: boolean;
};

// The web's Select. The list opens in place, under the field, so it also works inside a
// Modal without stacking a second one.
export function SelectField({
  placeholder,
  value,
  options,
  onChange,
  clearLabel,
  invalid,
}: Props) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);

  function pick(next: number | null) {
    onChange(next);
    setOpen(false);
  }

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          selected ? `${placeholder}: ${selected.label}` : placeholder
        }
        accessibilityState={{ expanded: open }}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(!open);
        }}
        style={[styles.trigger, invalid && styles.invalid]}
      >
        <Text
          numberOfLines={1}
          style={[styles.label, !selected && styles.placeholder]}
        >
          {selected?.label ?? placeholder}
        </Text>
        <WebIcon name="chevronDown" color={Brand.primary75} width={18} />
      </Pressable>
      {open && (
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          style={styles.list}
        >
          {options.length === 0 && <ActivityIndicator style={styles.loading} />}
          {options.map((option) => (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: option.value === value }}
              onPress={() => pick(option.value)}
              style={[
                styles.option,
                option.value === value && styles.optionSelected,
              ]}
            >
              <Text style={styles.label}>{option.detail ?? option.label}</Text>
            </Pressable>
          ))}
          {clearLabel && value !== null && (
            <Pressable
              accessibilityRole="button"
              onPress={() => pick(null)}
              style={[styles.option, styles.clear]}
            >
              <Text style={[styles.label, styles.clearLabel]}>
                {clearLabel}
              </Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  trigger: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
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
    flexShrink: 1,
    flexGrow: 1,
    fontFamily: DDin.medium,
    fontSize: 18,
    color: Brand.forestDark,
  },
  placeholder: {
    color: Brand.primary75,
  },
  list: {
    maxHeight: 240,
    marginTop: 4,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#C4D0C2",
    backgroundColor: Brand.white,
  },
  loading: {
    padding: 16,
  },
  option: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  optionSelected: {
    backgroundColor: Brand.primary15,
  },
  clear: {
    margin: 8,
    borderRadius: 22,
    backgroundColor: Brand.primary,
  },
  clearLabel: {
    textAlign: "center",
    color: Brand.white,
  },
});
