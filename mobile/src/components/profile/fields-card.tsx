import { useRef, useState, type ReactNode } from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";

import { Card, LINE } from "@/components/profile/card";
import { EditControls } from "@/components/profile/edit-controls";
import { LinkedText } from "@/components/profile/linked-text";
import type { WebIconName } from "@/components/icons/web-icons";
import { Brand, DDin } from "@/constants/brand";

export type Field<K extends string> = {
  name: K;
  label: string;
  /** Shown instead of an empty value. */
  emptyText: string;
  input: Pick<
    TextInputProps,
    "placeholder" | "keyboardType" | "autoComplete" | "autoCapitalize"
  >;
};

// A card of labelled values edited together (contact settings, team member info).
export function FieldsCard<K extends string>({
  icon,
  title,
  note,
  tinted,
  fields,
  values,
  onSave,
}: {
  icon: WebIconName;
  title: string;
  note?: ReactNode;
  tinted?: boolean;
  fields: Field<K>[];
  values: Record<K, string>;
  /** Reports its own errors; resolves false to keep the form open. */
  onSave: (values: Record<K, string>) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<Record<K, string> | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const inFlight = useRef(false);

  async function save() {
    if (!draft || inFlight.current) return;
    inFlight.current = true;
    setIsSaving(true);
    try {
      if (await onSave(draft)) setDraft(null);
    } finally {
      inFlight.current = false;
      setIsSaving(false);
    }
  }

  return (
    <Card
      icon={icon}
      title={title}
      tinted={tinted}
      controls={
        <EditControls
          subject={title}
          isEditing={draft !== null}
          isSaving={isSaving}
          onEdit={() => setDraft(values)}
          onSave={save}
          onCancel={() => setDraft(null)}
        />
      }
    >
      {note}
      {fields.map(({ name, label, emptyText, input }, index) => (
        <View key={name} style={[styles.row, index > 0 && styles.divided]}>
          <Text style={styles.label}>{label}</Text>
          {draft ? (
            <TextInput
              {...input}
              accessibilityLabel={label}
              autoCorrect={false}
              editable={!isSaving}
              value={draft[name]}
              onChangeText={(text) =>
                setDraft((current) => current && { ...current, [name]: text })
              }
              placeholderTextColor={Brand.placeholder}
              style={styles.input}
            />
          ) : (
            <LinkedText
              text={values[name] || emptyText}
              selectable
              style={styles.value}
            />
          )}
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: {
    paddingVertical: 12,
    gap: 2,
  },
  divided: {
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  label: {
    fontFamily: DDin.bold,
    fontSize: 14,
    color: Brand.forestDark,
  },
  value: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Brand.forestDark,
  },
  input: {
    marginTop: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: Brand.white,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: DDin.regular,
    fontSize: 16,
    color: Brand.forestDark,
  },
});
