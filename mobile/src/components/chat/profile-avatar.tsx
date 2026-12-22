import { Pressable } from "react-native";
import { useLocale, useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { profilePublicId } from "@/lib/chat-message";
import { openWeb } from "@/lib/open-web";

/** The other side of a chat, named for display (useDisplayName). */
export type ChatPartner = {
  publicId: string;
  name: string;
  avatarUrl?: string | null;
};

/** Opens the person's profile; an organisation has none, so its avatar is not a button. */
export function ProfileAvatar({
  partner,
  size,
  initials,
}: {
  partner: ChatPartner;
  size: number;
  initials: number;
}) {
  const t = useTranslations("App.chat");
  const locale = useLocale();
  const profileId = profilePublicId(partner.publicId);
  const avatar = (
    <Avatar
      name={partner.name}
      url={partner.avatarUrl}
      size={size}
      initials={initials}
    />
  );
  if (!profileId) return avatar;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("openProfile", { name: partner.name })}
      onPress={() => void openWeb(`/profile/${profileId}`, locale)}
    >
      {avatar}
    </Pressable>
  );
}
