import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { Brand, DDin } from "@/constants/brand";
import type { PostSource } from "@/lib/post";

/** Where a reposted post comes from; nothing for a post made here. */
export function SourceCard({ source }: { source: Omit<PostSource, "body"> }) {
  const t = useTranslations("PostDetail");
  const { author, originalUrl, hasDisclaimer } = source;
  if (!originalUrl && !hasDisclaimer) return null;
  return (
    <View style={styles.card}>
      {author && (
        <Text style={styles.text}>
          <Text style={styles.label}>{t("sourceAuthor")}</Text> {author}
        </Text>
      )}
      {originalUrl && (
        <Pressable
          accessibilityRole="link"
          hitSlop={8}
          // The Facebook app, where the user is signed in, when it is installed.
          onPress={() => void Linking.openURL(originalUrl)}
          style={({ pressed }) => [styles.link, pressed && { opacity: 0.6 }]}
        >
          <Text style={styles.label}>{t("sourceOriginalPost")}</Text>
          <WebIcon name="externalLink" color={Brand.forest} width={14} />
        </Pressable>
      )}
      {hasDisclaimer && (
        <Text style={styles.disclaimer}>
          {t.rich("sourceDisclaimer", {
            handle: (chunks) => (
              <Text key="handle" style={{ fontFamily: DDin.bold }}>
                {chunks}
              </Text>
            ),
          })}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: Brand.primary15,
  },
  text: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Brand.forest,
  },
  label: {
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 14,
    lineHeight: 20,
    color: Brand.forest,
  },
  link: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  disclaimer: {
    marginTop: 2,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: Brand.forest,
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 12,
    lineHeight: 18,
    color: Brand.redDark,
  },
});
