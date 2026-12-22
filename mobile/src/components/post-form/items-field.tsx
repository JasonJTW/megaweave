import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { TextField } from "@/components/fields/text-field";
import {
  LIMITS,
  type DraftCheck,
  type DraftItem,
} from "@/components/post-form/draft";
import { Brand, DDin } from "@/constants/brand";

// The post's items, each a name and a quantity, with a button that adds a row.
export function ItemsField({
  items,
  onChange,
  invalid,
}: {
  items: DraftItem[];
  onChange: (items: DraftItem[]) => void;
  /** By row (checkDraft); undefined while nothing should be marked. */
  invalid?: DraftCheck["items"];
}) {
  const t = useTranslations("PostForm");
  const tForm = useTranslations("App.postForm");
  const formatter = useFormatter();
  const full = items.length >= LIMITS.items;

  const edit = (key: number, change: Partial<DraftItem>) =>
    onChange(
      items.map((item) => (item.key === key ? { ...item, ...change } : item)),
    );

  return (
    <View style={styles.field}>
      {items.map((item, i) => (
        <View key={item.key} style={styles.row}>
          <TextField
            style={styles.title}
            placeholder={t("itemPlaceholder")}
            value={item.title}
            onChangeText={(title) => edit(item.key, { title })}
            maxLength={LIMITS.itemTitle}
            invalid={invalid?.[i]?.title}
            // The first press empties the name, the next one removes the row.
            onClear={() =>
              item.title.trim()
                ? edit(item.key, { title: "" })
                : onChange(items.filter(({ key }) => key !== item.key))
            }
            clearLabel={tForm(item.title.trim() ? "clearItem" : "removeItem", {
              index: i + 1,
            })}
          />
          <TextField
            style={styles.quantity}
            placeholder={t("quantityPlaceholder")}
            value={item.quantity}
            onChangeText={(text) =>
              edit(item.key, { quantity: text.replace(/\D/g, "") })
            }
            keyboardType="number-pad"
            maxLength={6}
            textAlign="center"
            invalid={invalid?.[i]?.quantity}
          />
        </View>
      ))}
      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("addItem")}
          accessibilityState={{ disabled: full }}
          disabled={full}
          onPress={() =>
            onChange([
              ...items,
              {
                key: Math.max(-1, ...items.map(({ key }) => key)) + 1,
                title: "",
                quantity: "",
              },
            ])
          }
          style={[styles.add, full && { opacity: 0.5 }]}
        >
          <Text style={styles.addLabel}>+</Text>
        </Pressable>
        {items.length > 0 && (
          <Text style={[styles.count, full && styles.countFull]}>
            {t("itemCount", {
              count: formatter.number(items.length),
              max: formatter.number(LIMITS.items),
            })}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: 10,
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  title: {
    flex: 1,
  },
  quantity: {
    width: 116,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  add: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "#C4D0C2",
    backgroundColor: Brand.white,
  },
  addLabel: {
    fontFamily: DDin.semibold,
    fontSize: 24,
    color: Brand.primary,
  },
  count: {
    fontFamily: DDin.regular,
    fontSize: 12,
    color: Brand.placeholder,
  },
  countFull: {
    fontFamily: DDin.bold,
    color: "#EF4444",
  },
});
