import { useMemo } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { toQR } from "toqr";
import { useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

// The web's ShareQrModal: a code others scan to open this user's public profile.
export function ShareQrModal({
  visible,
  onClose,
  username,
  avatarUrl,
  url,
}: {
  visible: boolean;
  onClose: () => void;
  username: string;
  avatarUrl?: string | null;
  url: string;
}) {
  const t = useTranslations("ShareQr");
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.screen}>
        <Pressable
          accessible={false}
          onPress={onClose}
          style={[StyleSheet.absoluteFill, styles.backdrop]}
        />
        <View style={styles.dialog} accessibilityViewIsModal>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("close")}
            hitSlop={12}
            onPress={onClose}
            style={styles.close}
          >
            <WebIcon name="x" color={Brand.primary75} width={16} />
          </Pressable>
          <Avatar
            name={username}
            url={avatarUrl}
            size={48}
            style={styles.avatar}
          />
          <Text accessibilityRole="header" style={styles.name}>
            {username || t("usernameFallback")}
          </Text>
          <Text style={styles.description}>{t("description")}</Text>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`QR code: ${url}`}
            style={styles.code}
          >
            <QrCode value={url} size={168} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function QrCode({ value, size }: { value: string; size: number }) {
  const { path, width } = useMemo(() => {
    const modules = toQR(value);
    const width = Math.sqrt(modules.length);
    let path = "";
    modules.forEach((dark, i) => {
      if (dark) path += `M${i % width} ${Math.floor(i / width)}h1v1h-1z`;
    });
    return { path, width };
  }, [value]);

  return (
    <Svg width={size} height={size} viewBox={`0 0 ${width} ${width}`}>
      <Path d={path} fill={Brand.primary} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  backdrop: {
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  dialog: {
    width: 250,
    borderRadius: 20,
    backgroundColor: Brand.white,
    padding: 24,
    alignItems: "center",
  },
  close: {
    position: "absolute",
    right: 12,
    top: 12,
    padding: 4,
    zIndex: 1,
  },
  avatar: {
    borderRadius: 12,
    marginBottom: 12,
  },
  name: {
    fontFamily: DDin.bold,
    fontSize: 18,
    lineHeight: 24,
    textAlign: "center",
    color: Brand.forestDark,
  },
  description: {
    marginTop: 8,
    fontFamily: DDin.regular,
    fontSize: 12,
    color: Brand.primary75,
  },
  code: {
    marginTop: 16,
    borderRadius: 12,
    backgroundColor: Brand.primary15,
    padding: 16,
  },
});
