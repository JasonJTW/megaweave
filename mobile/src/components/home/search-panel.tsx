import { useEffect, useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslations } from "use-intl";

import { SelectField } from "@/components/fields/select-field";
import { TextField } from "@/components/fields/text-field";
import type { FeedFilters } from "@/components/home/use-feed-filters";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import { useCategoryName } from "@/i18n/display";
import { useCategories } from "@/lib/reference-data";

// The server refuses a longer search (SEARCH_QUERY_TOO_LONG).
const MAX_SEARCH_LENGTH = 300;

// The search and filter panel above the floating search button. Filters apply as they are
// picked; the text boxes apply on the keyboard's search key or the search button.
export function SearchPanel({
  visible,
  onClose,
  bottom,
  filters,
}: {
  visible: boolean;
  onClose: () => void;
  /** Distance from the screen's bottom edge. */
  bottom: number;
  filters: FeedFilters;
}) {
  const t = useTranslations("HomeFeed");
  const tHome = useTranslations("App.home");
  const insets = useSafeAreaInsets();
  const categories = useCategories();
  const categoryName = useCategoryName();
  const keyboardShown = useKeyboardShown();
  const { applied } = filters;

  function submit() {
    Keyboard.dismiss();
    filters.submit();
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={[styles.screen, { paddingTop: insets.top + 8 }]}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tHome("closeFilters")}
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[styles.panel, { marginBottom: keyboardShown ? 8 : bottom }]}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
          >
            <TextField
              placeholder={t("searchPlaceholder")}
              value={filters.searchText}
              onChangeText={filters.changeSearchText}
              onSubmitEditing={submit}
              returnKeyType="search"
              maxLength={MAX_SEARCH_LENGTH}
              onClear={
                filters.searchText || applied.search
                  ? () => filters.changeSearchText("")
                  : undefined
              }
              clearLabel={t("clearSearch")}
            />
            <PanelButton label={t("search")} onPress={submit} />
            <SelectField
              placeholder={t("categoryPlaceholder")}
              value={applied.categoryId}
              options={categories.map((category) => ({
                value: category.id,
                label: categoryName(category),
              }))}
              onChange={filters.setCategory}
              clearLabel={t("clearCategory")}
            />
            <TextField
              placeholder={t("locationPlaceholder")}
              value={filters.locationText}
              onChangeText={filters.changeLocationText}
              onSubmitEditing={submit}
              returnKeyType="search"
              onClear={
                filters.locationText
                  ? () => filters.changeLocationText("")
                  : undefined
              }
              clearLabel={tHome("clearLocation")}
            />
            <View style={styles.row}>
              <PanelButton
                label={t("wishOnly")}
                icon="elf"
                selected={applied.type === "wish"}
                onPress={() => filters.toggleType("wish")}
              />
              <PanelButton
                label={t("shareOnly")}
                icon="reuse"
                selected={applied.type === "share"}
                onPress={() => filters.toggleType("share")}
              />
            </View>
            <PanelButton
              label={t("hideOverdue")}
              selected={filters.hideOverdue}
              selectedColors={{ background: "#FFEBEE", text: Brand.redDark }}
              onPress={filters.toggleHideOverdue}
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function PanelButton({
  label,
  icon,
  selected,
  selectedColors = { background: "#9EB098", text: Brand.forestDark },
  onPress,
}: {
  label: string;
  icon?: "elf" | "reuse";
  /** For a toggle; leave it out for a plain button. */
  selected?: boolean;
  selectedColors?: { background: string; text: string };
  onPress: () => void;
}) {
  const color = selected ? selectedColors.text : Brand.forestDark;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        selected && { backgroundColor: selectedColors.background },
        pressed && { opacity: 0.8 },
      ]}
    >
      <Text style={[styles.buttonLabel, { color }]}>{label}</Text>
      {icon && <WebIcon name={icon} color={color} width={20} height={20} />}
    </Pressable>
  );
}

function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const [show, hide] =
      Platform.OS === "ios"
        ? (["keyboardWillShow", "keyboardWillHide"] as const)
        : (["keyboardDidShow", "keyboardDidHide"] as const);
    const subscriptions = [
      Keyboard.addListener(show, () => setShown(true)),
      Keyboard.addListener(hide, () => setShown(false)),
    ];
    return () => subscriptions.forEach((each) => each.remove());
  }, []);
  return shown;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    justifyContent: "flex-end",
  },
  panel: {
    flexShrink: 1,
    marginHorizontal: 32,
    borderRadius: 30,
    borderBottomRightRadius: 0,
    backgroundColor: "rgba(35,54,26,0.88)",
    overflow: "hidden",
  },
  content: {
    padding: 24,
    gap: 10,
  },
  row: {
    flexDirection: "row",
    gap: 10,
  },
  button: {
    minHeight: 44,
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 22,
    backgroundColor: Brand.white,
    paddingHorizontal: 8,
  },
  buttonLabel: {
    flexShrink: 1,
    fontFamily: DDin.semibold,
    fontSize: 18,
    letterSpacing: 0.5,
  },
});
