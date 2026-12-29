import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

/** A quantity from 1 to `max`: step it, or type it. */
export function QuantityStepper({
  subject,
  value,
  max,
  onChange,
}: {
  /** What is counted, for screen readers. */
  subject: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const t = useTranslations("App.chat");
  // What is typed while it is not a quantity yet ("" or "0"); null otherwise.
  const [typing, setTyping] = useState<string | null>(null);

  function type(text: string) {
    const digits = text.replace(/\D/g, "");
    const quantity = Math.min(Number(digits), max);
    setTyping(quantity >= 1 ? null : digits);
    if (quantity >= 1) onChange(quantity);
  }

  const step = (icon: "minus" | "plus", next: number) => {
    const disabled = next < 1 || next > max;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(icon === "plus" ? "more" : "fewer", {
          title: subject,
        })}
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={{ top: 6, bottom: 6 }}
        onPress={() => {
          setTyping(null);
          onChange(next);
        }}
        style={[styles.step, disabled && { opacity: 0.3 }]}
      >
        <WebIcon name={icon} color={Brand.gray700} width={14} />
      </Pressable>
    );
  };

  return (
    <View style={styles.stepper}>
      {step("minus", value - 1)}
      <TextInput
        accessibilityLabel={t("quantityOf", { title: subject })}
        value={typing ?? String(value)}
        onChangeText={type}
        onBlur={() => setTyping(null)}
        keyboardType="number-pad"
        selectTextOnFocus
        style={styles.input}
      />
      {step("plus", value + 1)}
    </View>
  );
}

const styles = StyleSheet.create({
  stepper: {
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Brand.gray300,
    backgroundColor: Brand.white,
  },
  step: {
    width: 34,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  input: {
    minWidth: 40,
    height: "100%",
    paddingVertical: 0,
    paddingHorizontal: 4,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "#E5E7EB",
    textAlign: "center",
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 15,
    color: Brand.gray800,
  },
});
