import { StyleSheet, Text, TextInput } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { Card } from "@/components/profile/card";
import { EditControls } from "@/components/profile/edit-controls";
import { LinkedText } from "@/components/profile/linked-text";
import { useTextEdit } from "@/components/profile/use-text-edit";
import { Brand, DDin } from "@/constants/brand";

export function BioCard({
  bio,
  joinedAt,
  onSave,
}: {
  bio: string;
  joinedAt: string;
  onSave: (bio: string) => Promise<void>;
}) {
  const t = useTranslations("UserSettings");
  const title = useTranslations("Profile")("aboutMe");
  const format = useFormatter();
  const edit = useTextEdit(bio, onSave, t("bioUpdateFailed"));

  return (
    <Card
      icon="user"
      title={title}
      titleSize={24}
      controls={
        <EditControls
          subject={title}
          isEditing={edit.draft !== null}
          isSaving={edit.isSaving}
          onEdit={edit.start}
          onSave={edit.submit}
          onCancel={edit.cancel}
        />
      }
    >
      {edit.draft === null ? (
        <LinkedText
          text={edit.value || t("bioEmpty")}
          selectable
          style={styles.bio}
        />
      ) : (
        <TextInput
          accessibilityLabel={title}
          autoFocus
          multiline
          value={edit.draft}
          onChangeText={edit.setDraft}
          placeholder={t("bioPlaceholder")}
          placeholderTextColor={Brand.placeholder}
          style={styles.input}
        />
      )}
      {joinedAt ? (
        <Text style={styles.joined}>
          {t("joinedAt", {
            date: format.dateTime(new Date(joinedAt), {
              year: "numeric",
              month: "long",
            }),
          })}
        </Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  bio: {
    minHeight: 140,
    fontFamily: DDin.medium,
    fontSize: 16,
    lineHeight: 26,
    color: Brand.primary,
  },
  input: {
    height: 140,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Brand.gray300,
    paddingHorizontal: 16,
    paddingVertical: 12,
    textAlignVertical: "top",
    fontFamily: DDin.medium,
    fontSize: 18,
    color: Brand.primary,
  },
  joined: {
    marginTop: 8,
    fontFamily: DDin.semibold,
    fontSize: 16,
    letterSpacing: 0.8,
    color: Brand.primary75,
  },
});
