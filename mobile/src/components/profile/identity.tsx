import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { FallbackImage } from "@/components/fallback-image";
import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { Brand, DDin } from "@/constants/brand";
import type { SessionUser } from "@/lib/auth";

// The parts of a profile card that the user's own page and other people's share.

export type ProfileStats = {
  postCount: number;
  weaveCount: number;
  points: number;
};

/** The big photo, or the name's first letter. */
export function ProfilePhoto({
  username,
  url,
  busy = false,
}: {
  username: string;
  url?: string | null;
  busy?: boolean;
}) {
  const t = useTranslations("Profile");
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={t("avatarAlt", { username })}
      style={styles.avatar}
    >
      <FallbackImage
        sources={[url ?? null]}
        placeholder={
          <Text style={styles.initial}>{username.charAt(0) || "?"}</Text>
        }
        style={StyleSheet.absoluteFill}
        contentFit="cover"
      />
      {busy && (
        <View style={styles.removing}>
          <ActivityIndicator color={Brand.white} />
        </View>
      )}
    </View>
  );
}

/** The role's badge, and a glowing line for contributors and admins. */
export function Role({
  role,
  contributorText,
}: {
  role: SessionUser["role"];
  contributorText: string;
}) {
  const t = useTranslations("Profile");
  return (
    <>
      <View style={styles.role}>
        <Text style={styles.roleText}>{t("role", { role })}</Text>
      </View>
      {role !== "user" && (
        <View style={styles.welcome}>
          <WebIcon name="weaving" color={Brand.blue} width={20} />
          <Text style={styles.welcomeText}>{contributorText}</Text>
        </View>
      )}
    </>
  );
}

export function Stats({ stats }: { stats: ProfileStats }) {
  const t = useTranslations("Profile");
  return (
    <View style={styles.stats}>
      <Stat label={t("statPosts")} value={stats.postCount} />
      <Stat label={t("statWeaved")} value={stats.weaveCount} />
      <Stat label={t("statPoints")} value={stats.points} />
    </View>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <View accessible style={styles.stat}>
      <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
        {String(value).padStart(2, "0")}
      </Text>
      <Text style={styles.statLabel} numberOfLines={1} adjustsFontSizeToFit>
        {label}
      </Text>
    </View>
  );
}

const INK = "#222222";

const styles = StyleSheet.create({
  avatar: {
    width: 220,
    height: 222,
    borderRadius: 16,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.secondary,
  },
  initial: {
    fontFamily: DDin.bold,
    fontSize: 36,
    color: Brand.gray800,
  },
  removing: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  role: {
    marginTop: 16,
    borderRadius: 999,
    borderWidth: 0.5,
    borderColor: Brand.redLight,
    backgroundColor: "rgba(192,84,33,0.4)",
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  roleText: {
    fontFamily: DDin.medium,
    fontSize: 14,
    color: Brand.white,
  },
  welcome: {
    alignSelf: "stretch",
    marginTop: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "#3B82F6",
    backgroundColor: "#EEF7F5",
    padding: 12,
    boxShadow:
      "0 0 20px rgba(59,130,246,0.6), 0 0 40px rgba(147,51,234,0.4), 0 0 60px rgba(236,72,153,0.3)",
  },
  welcomeText: {
    flexShrink: 1,
    fontFamily: DDin.bold,
    fontSize: 16,
    letterSpacing: 1.6,
    color: Brand.blue,
  },
  stats: {
    marginTop: 32,
    alignSelf: "stretch",
    flexDirection: "row",
    gap: 16,
  },
  stat: {
    flex: 1,
    alignItems: "center",
    borderRadius: 15,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 6,
    paddingVertical: 14,
  },
  statValue: {
    fontFamily: DDin.bold,
    fontSize: 28,
    lineHeight: 42,
    color: INK,
  },
  statLabel: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    letterSpacing: 0.8,
    color: INK,
  },
});
