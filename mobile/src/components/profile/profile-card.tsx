import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { EditControls } from "@/components/profile/edit-controls";
import {
  ProfilePhoto,
  Role,
  Stats,
  type ProfileStats,
} from "@/components/profile/identity";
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
  stats: ProfileStats;
  onShare: () => void;
  onChangeAvatar: () => void;
  onRemoveAvatar: () => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
}) {
  const t = useTranslations("UserSettings");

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
      <Role role={user.role} contributorText={t("welcomeContributor")} />
      <Stats stats={stats} />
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
  const tApp = useTranslations("App.profile");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const [removing, setRemoving] = useState(false);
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
      <ProfilePhoto username={username} url={url} busy={removing} />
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
});
