import { Image } from "expo-image";
import { useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { Brand, DDin } from "@/constants/brand";

// A round profile picture, or the name's first letters when there is none (or it fails
// to load). Pass the display name (useDisplayName), not the raw one.
export function Avatar({
  name,
  url,
  size = 40,
  initials = 1,
  style,
}: {
  name: string;
  url?: string | null;
  size?: number;
  initials?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <View
      accessibilityLabel={name || undefined}
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 2 },
        style,
      ]}
    >
      {url && url !== failedUrl ? (
        <Image
          source={url}
          style={StyleSheet.absoluteFill}
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <Text style={[styles.initials, { fontSize: size * 0.4 }]}>
          {name.slice(0, initials).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    backgroundColor: Brand.primary15,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  initials: {
    fontFamily: DDin.semibold,
    color: Brand.forestDark,
  },
});
