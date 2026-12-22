import * as Updates from "expo-updates";
import { useTranslations } from "use-intl";

import { ThemedText } from "@/components/themed-text";

// When the running JavaScript was published (or built, for the bundle inside the app), in
// the phone's time zone: tells whether an over-the-air update has arrived. Nothing in
// MegaNightly, whose JavaScript comes from Metro. Pass `color` on a screen whose background
// does not follow the theme.
export function UpdateVersion({ color }: { color?: string }) {
  const t = useTranslations("App");
  const { createdAt } = Updates;
  if (!createdAt) return null;

  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${createdAt.getMonth() + 1}/${createdAt.getDate()}`;
  const time = `${pad(createdAt.getHours())}:${pad(createdAt.getMinutes())}`;
  return (
    <ThemedText
      type="small"
      themeColor="textSecondary"
      style={color ? { color } : undefined}
    >
      {t("updatedAt", { date: `${date} ${time}` })}
    </ThemedText>
  );
}
