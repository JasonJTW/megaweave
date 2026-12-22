import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import type { FeedFilters } from "@/components/home/use-feed-filters";
import { Brand, DDin } from "@/constants/brand";
import { useCategoryName } from "@/i18n/display";
import { useCategories } from "@/lib/reference-data";

// The filters in use, under the create-post buttons; tapping one removes it.
export function FilterBadges({ filters }: { filters: FeedFilters }) {
  const t = useTranslations("HomeFeed");
  const tHome = useTranslations("App.home");
  const categories = useCategories();
  const categoryName = useCategoryName();
  const { categoryId, province, city, location } = filters.applied;

  const badges: { label: string; remove: () => void }[] = [];
  if (categoryId !== null) {
    const category = categories.find(({ id }) => id === categoryId);
    badges.push({
      label: t("categoryFilter", {
        name: categoryName(category) || t("unknownCategory"),
      }),
      remove: () => filters.setCategory(null),
    });
  }
  if (province) {
    badges.push({
      label: t("provinceFilter", { value: province }),
      remove: () => filters.removePlace("province"),
    });
  }
  if (city) {
    badges.push({
      label: t("cityFilter", { value: city }),
      remove: () => filters.removePlace("city"),
    });
  }
  if (location) {
    badges.push({
      label: t("locationFilter", { value: location }),
      remove: () => filters.removePlace("location"),
    });
  }
  if (badges.length === 0) return null;

  return (
    <View style={styles.badges}>
      {badges.map(({ label, remove }) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          accessibilityLabel={tHome("removeFilter", { filter: label })}
          hitSlop={4}
          onPress={remove}
          style={({ pressed }) => [styles.badge, pressed && { opacity: 0.7 }]}
        >
          <Text style={styles.label} numberOfLines={1}>
            {label}
          </Text>
          <WebIcon name="x" color={Brand.white} width={14} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  badges: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
  },
  badge: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 999,
    backgroundColor: Brand.primary75,
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 8,
  },
  label: {
    flexShrink: 1,
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.white,
  },
});
