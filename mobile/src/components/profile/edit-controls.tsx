import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

// The pencil, or Save and Cancel while editing. `subject` tells screen readers which part
// of the page the buttons belong to.
export function EditControls({
  subject,
  isEditing,
  isSaving = false,
  canSave = true,
  onEdit,
  onSave,
  onCancel,
}: {
  subject: string;
  isEditing: boolean;
  isSaving?: boolean;
  canSave?: boolean;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("UserSettings");

  if (!isEditing) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t("edit")} ${subject}`}
        accessibilityState={{ disabled: isSaving }}
        disabled={isSaving}
        hitSlop={8}
        onPress={onEdit}
        style={({ pressed }) => [
          styles.edit,
          (pressed || isSaving) && styles.dimmed,
        ]}
      >
        <WebIcon name="edit" width={16} />
      </Pressable>
    );
  }
  const saveDisabled = !canSave || isSaving;
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t("save")} ${subject}`}
        accessibilityState={{ disabled: saveDisabled, busy: isSaving }}
        disabled={saveDisabled}
        hitSlop={6}
        onPress={onSave}
        style={({ pressed }) => [
          styles.button,
          styles.save,
          (pressed || saveDisabled) && styles.dimmed,
        ]}
      >
        <WebIcon name="save" color={Brand.primary} width={14} />
        <Text style={[styles.label, { color: Brand.primary }]}>
          {t("save")}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t("cancel")} ${subject}`}
        accessibilityState={{ disabled: isSaving }}
        disabled={isSaving}
        hitSlop={6}
        onPress={onCancel}
        style={({ pressed }) => [
          styles.button,
          styles.cancel,
          (pressed || isSaving) && styles.dimmed,
        ]}
      >
        <WebIcon name="x" color={Brand.gray700} width={14} />
        <Text style={[styles.label, { color: Brand.gray700 }]}>
          {t("cancel")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  edit: {
    padding: 8,
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  save: {
    backgroundColor: "rgba(22,163,74,0.2)",
  },
  cancel: {
    backgroundColor: "rgba(75,85,99,0.2)",
  },
  dimmed: {
    opacity: 0.5,
  },
  label: {
    fontFamily: DDin.medium,
    fontSize: 14,
  },
});
