import { Image } from "expo-image";
import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { EditControls } from "@/components/profile/edit-controls";
import { useTextEdit } from "@/components/profile/use-text-edit";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import type { SessionUser } from "@/lib/auth";

// NEXT_PUBLIC_USERNAME_MAX_LENGTH in client/.env.production.
const USERNAME_MAX_LENGTH = 30;

// Who the user is: photo, name, email, role and totals.
export function ProfileCard({
  user,
  stats,
  onShare,
  onChangeAvatar,
  onRemoveAvatar,
  onSaveUsername,
}: {
  user: SessionUser;
  stats: { postCount: number; weaveCount: number; points: number };
  onShare: () => void;
  onChangeAvatar: () => void;
  onRemoveAvatar: () => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
}) {
  const t = useTranslations("UserSettings");
  const tProfile = useTranslations("Profile");

  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("shareProfile")}
        hitSlop={8}
        onPress={onShare}
        style={({ pressed }) => [styles.share, pressed && { opacity: 0.5 }]}
      >
        <WebIcon name="share" color={Brand.forestDark} width={18} />
      </Pressable>

      <AvatarSection
        user={user}
        onChange={onChangeAvatar}
        onRemove={onRemoveAvatar}
      />
      <Username username={user.username} onSave={onSaveUsername} />
      <Text style={styles.email}>{user.email}</Text>
      <View style={styles.role}>
        <Text style={styles.roleText}>
          {tProfile("role", { role: user.role })}
        </Text>
      </View>
      {user.role !== "user" && (
        <View style={styles.welcome}>
          <WebIcon name="weaving" color={Brand.blue} width={20} />
          <Text style={styles.welcomeText}>{t("welcomeContributor")}</Text>
        </View>
      )}

      <View style={styles.stats}>
        <Stat label={tProfile("statPosts")} value={stats.postCount} />
        <Stat label={tProfile("statWeaved")} value={stats.weaveCount} />
        <Stat label={tProfile("statPoints")} value={stats.points} />
      </View>
    </View>
  );
}

function AvatarSection({
  user,
  onChange,
  onRemove,
}: {
  user: SessionUser;
  onChange: () => void;
  onRemove: () => Promise<void>;
}) {
  const t = useTranslations("UserSettings");
  const tProfile = useTranslations("Profile");
  const tApp = useTranslations("App.profile");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const [removing, setRemoving] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { username, avatar_url: url } = user;

  async function remove() {
    setRemoving(true);
    try {
      await onRemove();
    } catch (error) {
      toast(apiErrorMessage(error, t("avatarRemoveFailed")), "error");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={tProfile("avatarAlt", { username })}
        style={styles.avatar}
      >
        {url && url !== failedUrl ? (
          <Image
            source={url}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            onError={() => setFailedUrl(url)}
          />
        ) : (
          <Text style={styles.initial}>{username.charAt(0) || "?"}</Text>
        )}
        {removing && (
          <View style={styles.removing}>
            <ActivityIndicator color={Brand.white} />
          </View>
        )}
      </View>
      {url ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: removing }}
          disabled={removing}
          onPress={remove}
          style={({ pressed }) => [styles.remove, pressed && { opacity: 0.6 }]}
        >
          <Text style={styles.removeText}>{t("removeAvatar")}</Text>
        </Pressable>
      ) : null}
      {/* No upload here: an image picker is a native module the installed app lacks. */}
      <Pressable accessibilityRole="link" hitSlop={8} onPress={onChange}>
        <Text style={styles.hint}>{tApp("avatarHint")}</Text>
      </Pressable>
    </>
  );
}

function Username({
  username,
  onSave,
}: {
  username: string;
  onSave: (username: string) => Promise<void>;
}) {
  const t = useTranslations("UserSettings");
  const tAuth = useTranslations("Auth");
  const edit = useTextEdit(
    username,
    (value) => onSave(value.trim()),
    t("usernameUpdateFailed"),
  );
  const canSave = Boolean(edit.draft?.trim());
  const controls = (
    <EditControls
      subject={tAuth("username")}
      isEditing={edit.draft !== null}
      isSaving={edit.isSaving}
      canSave={canSave}
      onEdit={edit.start}
      onSave={edit.submit}
      onCancel={edit.cancel}
    />
  );

  if (edit.draft === null) {
    return (
      <View style={styles.nameRow}>
        {/* Balances the pencil, so the name stays centred. */}
        <View style={styles.pencilSpace} />
        <Text style={styles.name} numberOfLines={2}>
          {edit.value}
        </Text>
        <View style={styles.pencilSpace}>{controls}</View>
      </View>
    );
  }
  return (
    <View style={styles.nameEditor}>
      <View style={styles.nameControls}>{controls}</View>
      <TextInput
        accessibilityLabel={t("editUsername")}
        autoFocus
        autoCorrect={false}
        maxLength={USERNAME_MAX_LENGTH}
        returnKeyType="done"
        value={edit.draft}
        onChangeText={edit.setDraft}
        onSubmitEditing={() => canSave && edit.submit()}
        style={styles.nameInput}
      />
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
  card: {
    alignItems: "center",
    borderRadius: 30,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: Brand.white,
    padding: 24,
  },
  share: {
    position: "absolute",
    top: 24,
    right: 24,
    zIndex: 1,
    padding: 6,
  },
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
  remove: {
    marginTop: 12,
    borderRadius: 8,
    backgroundColor: "rgba(220,38,38,0.1)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  removeText: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: "#DC2626",
  },
  hint: {
    marginTop: 10,
    fontFamily: DDin.regular,
    fontSize: 13,
    color: Brand.primary75,
    textDecorationLine: "underline",
  },
  nameRow: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
  },
  pencilSpace: {
    width: 32,
  },
  name: {
    flexShrink: 1,
    fontFamily: DDin.bold,
    fontSize: 20,
    lineHeight: 30,
    textAlign: "center",
    color: INK,
  },
  nameEditor: {
    marginTop: 12,
    alignSelf: "stretch",
    gap: 8,
  },
  nameControls: {
    alignSelf: "flex-end",
  },
  nameInput: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Brand.gray300,
    backgroundColor: Brand.gray100,
    paddingHorizontal: 8,
    paddingVertical: 8,
    textAlign: "center",
    fontFamily: DDin.bold,
    fontSize: 20,
    color: INK,
  },
  email: {
    marginTop: 4,
    fontFamily: DDin.regular,
    fontSize: 14,
    letterSpacing: 0.28,
    color: "#9CA3AF",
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
