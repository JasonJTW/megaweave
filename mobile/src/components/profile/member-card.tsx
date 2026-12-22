import { StyleSheet, Text } from "react-native";
import { useTranslations } from "use-intl";

import { Card } from "@/components/profile/card";
import { FieldsCard } from "@/components/profile/fields-card";
import type { MemberValues } from "@/components/profile/use-me";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";

// What the team page shows about a contributor or admin.
export function MemberCard({
  member,
  onSave,
}: {
  /** null when the account has no team page entry; the server can only update one. */
  member: MemberValues | null;
  onSave: (values: MemberValues) => Promise<void>;
}) {
  const t = useTranslations("UserSettings");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();

  if (!member) {
    return (
      <Card icon="users" title={t("teamMemberInfo")} tinted>
        <Text style={styles.note}>{t("memberNotFound")}</Text>
      </Card>
    );
  }

  async function save(values: MemberValues) {
    try {
      await onSave(values);
      toast(t("memberSaved"));
      return true;
    } catch (error) {
      toast(apiErrorMessage(error, t("memberSaveFailed")), "error");
      return false;
    }
  }

  return (
    <FieldsCard
      icon="users"
      title={t("teamMemberInfo")}
      tinted
      note={<Text style={styles.note}>{t("teamOnly")}</Text>}
      values={member}
      onSave={save}
      fields={[
        {
          name: "title",
          label: t("memberTitle"),
          emptyText: t("noMemberTitle"),
          input: { placeholder: t("memberTitlePlaceholder") },
        },
        {
          name: "location",
          label: t("location"),
          emptyText: t("noLocation"),
          input: { placeholder: t("locationPlaceholder") },
        },
        {
          name: "website",
          label: t("website"),
          emptyText: t("noWebsite"),
          input: {
            placeholder: "https://your-website.com",
            keyboardType: "url",
            autoComplete: "url",
            autoCapitalize: "none",
          },
        },
        {
          name: "email",
          label: t("email"),
          emptyText: t("noEmail"),
          input: {
            placeholder: t("emailPlaceholder"),
            keyboardType: "email-address",
            autoComplete: "email",
            autoCapitalize: "none",
          },
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  note: {
    fontFamily: DDin.regular,
    fontSize: 14,
    letterSpacing: 0.28,
    color: Brand.forestDark,
  },
});
