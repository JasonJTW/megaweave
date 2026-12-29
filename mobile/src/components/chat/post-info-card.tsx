import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import { QuantityStepper } from "@/components/chat/quantity-stepper";
import { FallbackImage } from "@/components/fallback-image";
import { SelectField } from "@/components/fields/select-field";
import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import { imageUrl, postImageKeys } from "@/lib/images";
import type { Post } from "@/lib/post";
import { useActingUnits } from "@/lib/weave";
import {
  selectedItems,
  setItemQuantity,
  toggleItem,
  type DraftItem,
  type WeaveDraft,
} from "@/lib/weave-draft";

/** SelectField values are numbers; no unit has this id. */
const MYSELF = 0;

/** The post a chat was opened from: pick its items and quantities, then send the request. */
export function PostInfoCard({
  post,
  draft,
  onChange,
  onSubmit,
}: {
  post: Post;
  draft: WeaveDraft;
  onChange: (draft: WeaveDraft) => void;
  /** `actingUnitId` as in WeaveRequest. */
  onSubmit: (actingUnitId: number | null | undefined) => Promise<void>;
}) {
  const t = useTranslations("Chat.postInfo");
  const tApp = useTranslations("App");
  const apiErrorMessage = useApiErrorMessage();
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  // Someone with several identities says which one is asking; there is no default (ADR 0004).
  const acting = useActingUnits(post);
  const [actingAs, setActingAs] = useState<number | null>(null);
  const mustChoose = acting.units.length > 0;

  const count = selectedItems(draft).length;
  // An organisation's stock is tracked, so it is never asked for as a whole.
  const needsItems = draft.mode === "custom" || post.org_id != null;
  const canSubmit =
    !sending &&
    acting.isKnown &&
    (!needsItems || count > 0) &&
    (!mustChoose || actingAs !== null);
  const [key] = postImageKeys(post);

  async function submit() {
    setSending(true);
    await onSubmit(
      !mustChoose ? undefined : actingAs === MYSELF ? null : actingAs,
    );
    setSending(false);
  }

  return (
    <View style={styles.card} testID="post-info">
      <View style={styles.top}>
        <View style={styles.thumbnail}>
          <FallbackImage
            sources={[imageUrl(key, "thumb"), imageUrl(key, "original")]}
            placeholder={<Text style={styles.noImage}>{t("noImage")}</Text>}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
          />
        </View>
        <View style={styles.summary}>
          <Text style={styles.title} numberOfLines={1}>
            {post.title}
          </Text>
          <View style={styles.selection}>
            <Text style={styles.selected}>
              {draft.mode === "custom"
                ? t("selectedCount", { count })
                : t("selectedAll")}
            </Text>
            {draft.items.length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                hitSlop={12}
                onPress={() => setExpanded(!expanded)}
                style={styles.toggle}
              >
                <Text style={styles.toggleLabel}>
                  {expanded
                    ? t("hideItems")
                    : t("chooseItems", { count: draft.items.length })}
                </Text>
                <View style={expanded && { transform: [{ rotate: "180deg" }] }}>
                  <WebIcon
                    name="chevronDown"
                    color={Brand.primary}
                    width={14}
                  />
                </View>
              </Pressable>
            )}
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit, busy: sending }}
          disabled={!canSubmit}
          onPress={() => void submit()}
          style={({ pressed }) => [
            styles.submit,
            (!canSubmit || pressed) && { opacity: 0.5 },
          ]}
        >
          {sending ? (
            <ActivityIndicator size="small" color={Brand.white} />
          ) : (
            <Text style={styles.submitLabel}>
              {draft.mode === "custom"
                ? t("submitWithCount", { type: post.type, count })
                : t("submit", { type: post.type })}
            </Text>
          )}
        </Pressable>
      </View>

      {acting.error !== undefined && (
        <Pressable
          accessibilityRole="button"
          onPress={() => void acting.retry()}
          style={styles.acting}
        >
          <Text style={styles.error}>
            {apiErrorMessage(acting.error)} {tApp("retry")}
          </Text>
        </Pressable>
      )}
      {mustChoose && (
        <View style={styles.acting}>
          <Text style={styles.actingLabel}>{t("actingAs")}</Text>
          <SelectField
            placeholder={t("actingAsPlaceholder")}
            value={actingAs}
            options={[
              ...acting.units.map(({ id, name }) => ({
                value: id,
                label: name,
              })),
              { value: MYSELF, label: t("actingAsMyself") },
            ]}
            onChange={setActingAs}
          />
        </View>
      )}

      {expanded && (
        <ScrollView style={styles.items} keyboardShouldPersistTaps="handled">
          {draft.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              onToggle={() => onChange(toggleItem(draft, item.id))}
              onQuantity={(quantity) =>
                onChange(setItemQuantity(draft, item.id, quantity))
              }
            />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function ItemRow({
  item,
  onToggle,
  onQuantity,
}: {
  item: DraftItem;
  onToggle: () => void;
  onQuantity: (quantity: number) => void;
}) {
  const t = useTranslations("Chat.postInfo");
  const inStock = item.quantityLeft > 0;
  return (
    <View style={[styles.item, !inStock && { opacity: 0.5 }]}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={item.title}
        accessibilityState={{ checked: item.selected, disabled: !inStock }}
        disabled={!inStock}
        onPress={onToggle}
        style={styles.itemLabel}
      >
        <View style={styles.checkbox}>
          {item.selected && <View style={styles.checked} />}
        </View>
        <Text style={styles.itemTitle} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={styles.left}>
          {t("quantityLeft", { quantity: item.quantityLeft })}
        </Text>
      </Pressable>
      {item.selected && (
        <QuantityStepper
          subject={item.title}
          value={item.quantity}
          max={item.quantityLeft}
          onChange={onQuantity}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    backgroundColor: Brand.primary15,
  },
  top: {
    minHeight: 80,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
  },
  thumbnail: {
    width: 48,
    height: 48,
    borderRadius: 6,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#E5E7EB",
  },
  noImage: {
    fontFamily: DDin.regular,
    fontSize: 11,
    color: "#6B7280",
  },
  summary: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 15,
    color: Brand.gray800,
  },
  selection: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 8,
  },
  selected: {
    fontFamily: DDin.regular,
    fontSize: 13,
    lineHeight: 18,
    color: "#6B7280",
  },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  toggleLabel: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 13,
    lineHeight: 18,
    color: Brand.primary,
  },
  submit: {
    minWidth: 64,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    paddingHorizontal: 14,
    backgroundColor: Brand.primary,
  },
  submitLabel: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 14,
    color: Brand.white,
  },
  acting: {
    gap: 4,
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  actingLabel: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 13,
    color: Brand.gray700,
  },
  error: {
    fontFamily: DDin.regular,
    fontSize: 13,
    color: "#DC2626",
  },
  items: {
    maxHeight: 200,
    borderTopWidth: 1,
    borderTopColor: LINE,
    backgroundColor: Brand.primary5,
  },
  item: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
  },
  itemLabel: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  checkbox: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 4,
    borderWidth: 2,
    borderColor: Brand.gray300,
    backgroundColor: Brand.white,
  },
  checked: {
    width: 14,
    height: 14,
    borderRadius: 2,
    backgroundColor: Brand.primary75,
  },
  itemTitle: {
    flexShrink: 1,
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 14,
    color: Brand.gray800,
  },
  left: {
    fontFamily: DDin.regular,
    fontSize: 12,
    color: Brand.primary75,
  },
});
