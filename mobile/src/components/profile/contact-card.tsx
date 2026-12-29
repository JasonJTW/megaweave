import { useTranslations } from "use-intl";

import { FieldsCard } from "@/components/profile/fields-card";
import { useToast } from "@/components/toast";
import { useApiErrorMessage } from "@/i18n/display";

type Contact = { contact_email: string; contact_phone: string };

export function ContactCard({
  contact,
  onSaveField,
}: {
  contact: Contact;
  onSaveField: (field: keyof Contact, value: string) => Promise<void>;
}) {
  const t = useTranslations("UserSettings");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();

  // The server saves one field per request; stop at the first it refuses.
  async function save(values: Contact) {
    for (const [field, failed] of [
      ["contact_email", t("contactEmailUpdateFailed")],
      ["contact_phone", t("contactPhoneUpdateFailed")],
    ] as const) {
      const value = values[field].trim();
      if (value === contact[field]) continue;
      try {
        await onSaveField(field, value);
      } catch (error) {
        toast(apiErrorMessage(error, failed), "error");
        return false;
      }
    }
    return true;
  }

  return (
    <FieldsCard
      icon="contactProfile"
      title={t("contactSettings")}
      values={contact}
      onSave={save}
      fields={[
        {
          name: "contact_email",
          label: t("email"),
          emptyText: t("noEmail"),
          input: {
            placeholder: t("emailPlaceholder"),
            keyboardType: "email-address",
            autoComplete: "email",
            autoCapitalize: "none",
          },
        },
        {
          name: "contact_phone",
          label: t("phone"),
          emptyText: t("noPhone"),
          input: {
            placeholder: t("phonePlaceholder"),
            keyboardType: "phone-pad",
            autoComplete: "tel",
          },
        },
      ]}
    />
  );
}
