import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { Orange } from "@/components/delivery/parts";
import { Brand, DDin } from "@/constants/brand";
import {
  VEHICLE_EMOJI,
  VEHICLE_SIZES,
  VEHICLES,
  type Quotes,
  type Vehicle,
} from "@/lib/delivery";

/** The vehicles with their limits, and their fares once there is a quote. */
export function VehiclePicker({
  selected,
  quotes,
  onSelect,
}: {
  selected: Vehicle;
  quotes: Quotes;
  onSelect: (vehicle: Vehicle) => void;
}) {
  const t = useTranslations("Lalamove");
  return (
    <View accessibilityRole="radiogroup" style={styles.list}>
      {VEHICLES.map((vehicle) => {
        const isSelected = vehicle === selected;
        const total = quotes[vehicle]?.priceBreakdown.total;
        // The others were quoted, so Lalamove does not offer this one on the route
        const unavailable = !total && Object.keys(quotes).length > 0;
        return (
          <Pressable
            key={vehicle}
            accessibilityRole="radio"
            accessibilityState={{ checked: isSelected, disabled: unavailable }}
            disabled={unavailable}
            onPress={() => onSelect(vehicle)}
            style={({ pressed }) => [
              styles.option,
              isSelected && styles.selected,
              pressed && { opacity: 0.7 },
              unavailable && { opacity: 0.5 },
            ]}
          >
            <Text style={styles.emoji}>{VEHICLE_EMOJI[vehicle]}</Text>
            <View style={styles.main}>
              <Text style={styles.name}>{t(`vehicles.${vehicle}.name`)}</Text>
              <Text style={styles.limits}>
                {t("order.vehicleDescription", {
                  size: VEHICLE_SIZES[vehicle],
                  weight: t(`vehicles.${vehicle}.weightLimit`),
                  useCase: t(`vehicles.${vehicle}.useCase`),
                })}
              </Text>
            </View>
            {total && <Text style={styles.fare}>NT$ {total}</Text>}
            {unavailable && (
              <Text style={styles.limits}>
                {t("quotation.vehicleUnavailable")}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 8,
  },
  option: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: "#E5E7EB",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  selected: {
    borderColor: Orange.button,
    backgroundColor: Orange.tint,
  },
  emoji: {
    fontSize: 24,
  },
  main: {
    flex: 1,
  },
  name: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 15,
    lineHeight: 21,
    color: Brand.gray800,
  },
  limits: {
    fontFamily: DDin.regular,
    fontSize: 12,
    lineHeight: 17,
    color: "#6B7280",
  },
  fare: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
    color: Orange.main,
  },
});
