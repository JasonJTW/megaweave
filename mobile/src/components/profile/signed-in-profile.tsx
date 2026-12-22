import { useEffect, useRef, useState, type RefObject } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocale, useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import type { WebIconName } from "@/components/icons/web-icons";
import { LanguageSwitcher } from "@/components/language-switcher";
import { BioCard } from "@/components/profile/bio-card";
import { LINE } from "@/components/profile/card";
import { ContactCard } from "@/components/profile/contact-card";
import { MemberCard } from "@/components/profile/member-card";
import { ProfileCard } from "@/components/profile/profile-card";
import { ShareQrModal } from "@/components/profile/share-qr-modal";
import { memberValues, useMe } from "@/components/profile/use-me";
import {
  UserPostCard,
  type UserPost,
} from "@/components/profile/user-post-card";
import type { ListedWeave } from "@/components/profile/weave-card";
import { WeaveList } from "@/components/profile/weave-list";
import { UpdateVersion } from "@/components/update-version";
import { Brand, DDin } from "@/constants/brand";
import { BottomTabInset } from "@/constants/theme";
import { useApiErrorMessage } from "@/i18n/display";
import { useOpenAppLink } from "@/lib/app-link";
import { useAuth, type SessionUser } from "@/lib/auth";
import { openWeb, webUrl } from "@/lib/open-web";

// The user's own page, laid out like the web's mobile /user page.
export function SignedInProfile({
  user,
  highlightWeaveId,
}: {
  user: SessionUser;
  /** The Weave a notification leads to: the page scrolls to it. */
  highlightWeaveId?: number;
}) {
  const t = useTranslations("Drawer");
  const locale = useLocale();
  const openLink = useOpenAppLink();
  const { me, error, isLoading, refresh, ...edits } = useMe(user);
  const [pulling, setPulling] = useState(false);
  const [sharing, setSharing] = useState(false);
  const listRef = useRef<FlatList<UserPost>>(null);
  const highlight = useHighlightedWeave(me?.weaves, highlightWeaveId, {
    listRef,
    refresh,
  });

  const openPost = (post: UserPost) => openLink(`/item/${post.public_id}`);
  const openWeave = (weave: ListedWeave) =>
    weave.conversation_id
      ? openLink(
          `/messages/${weave.conversation_id}?highlightWeaveId=${weave.id}`,
        )
      : openPost(weave.post);

  async function changeAvatarOnWeb() {
    await openWeb("/user", locale);
    await refresh();
  }

  async function pull() {
    setPulling(true);
    try {
      await refresh();
    } finally {
      setPulling(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <FlatList
        ref={listRef}
        testID="profile"
        data={me?.posts ?? []}
        numColumns={2}
        keyExtractor={(post) => String(post.id)}
        renderItem={({ item }) => (
          <View style={styles.post}>
            <UserPostCard post={item} onPress={openPost} />
          </View>
        )}
        refreshing={pulling}
        onRefresh={pull}
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <>
            <View style={styles.language}>
              <LanguageSwitcher />
            </View>
            <HeaderIcons />
            {me ? (
              <View
                style={styles.sections}
                onLayout={highlight.onSectionsLayout}
              >
                {error && <LoadError error={error} onRetry={refresh} />}
                <ProfileCard
                  user={user}
                  stats={me.stats}
                  onShare={() => setSharing(true)}
                  onChangeAvatar={changeAvatarOnWeb}
                  onRemoveAvatar={edits.removeAvatar}
                  onSaveUsername={edits.saveUsername}
                />
                <BioCard
                  bio={me.profile.bio}
                  joinedAt={user.joined_at}
                  onSave={(bio) => edits.saveField("bio", bio)}
                />
                <ContactCard
                  contact={{
                    contact_email: me.profile.contact_email ?? "",
                    contact_phone: me.profile.contact_phone ?? "",
                  }}
                  onSaveField={edits.saveField}
                />
                {user.role !== "user" && (
                  <MemberCard
                    member={me.member && memberValues(me.member)}
                    onSave={edits.saveMember}
                  />
                )}
                <View onLayout={highlight.onWeavesLayout}>
                  <WeaveList
                    weaves={me.weaves}
                    highlightWeaveId={highlightWeaveId}
                    onPress={openWeave}
                  />
                  <Text accessibilityRole="header" style={styles.postsTitle}>
                    {t("posts")}
                  </Text>
                </View>
              </View>
            ) : isLoading || !error ? (
              <Loading />
            ) : (
              <LoadError error={error} onRetry={refresh} />
            )}
          </>
        }
        ListFooterComponent={<AccountActions />}
      />
      <ShareQrModal
        visible={sharing}
        onClose={() => setSharing(false)}
        username={user.username}
        avatarUrl={user.avatar_url}
        url={webUrl(`/profile/${user.public_id}`, "zh-TW")}
      />
    </SafeAreaView>
  );
}

// Scrolls once to the Weave list, which shows the highlighted one first; a Weave newer than
// the loaded page is fetched first.
function useHighlightedWeave(
  weaves: ListedWeave[] | undefined,
  id: number | undefined,
  {
    listRef,
    refresh,
  }: { listRef: RefObject<FlatList<UserPost> | null>; refresh: () => unknown },
) {
  const [sectionsTop, setSectionsTop] = useState<number>();
  const [weavesTop, setWeavesTop] = useState<number>();
  const refreshedFor = useRef<number>(undefined);
  const scrolledTo = useRef<number>(undefined);
  const isListed = weaves?.some((weave) => weave.id === id);

  useEffect(() => {
    if (id === undefined || isListed === undefined) return;
    if (!isListed) {
      if (refreshedFor.current === id) return;
      refreshedFor.current = id;
      void refresh();
      return;
    }
    if (sectionsTop === undefined || weavesTop === undefined) return;
    if (scrolledTo.current === id) return;
    scrolledTo.current = id;
    listRef.current?.scrollToOffset({
      offset: sectionsTop + weavesTop,
      animated: true,
    });
  }, [id, isListed, listRef, refresh, sectionsTop, weavesTop]);

  return {
    onSectionsLayout: (event: LayoutChangeEvent) =>
      setSectionsTop(event.nativeEvent.layout.y),
    onWeavesLayout: (event: LayoutChangeEvent) =>
      setWeavesTop(event.nativeEvent.layout.y),
  };
}

const HEADER_ICONS: { name: WebIconName; color: string }[] = [
  { name: "reuse", color: Brand.gold },
  { name: "weaving", color: Brand.forest },
  { name: "elf", color: Brand.redDark },
  { name: "commonShare", color: Brand.blue },
];

function HeaderIcons() {
  const { width } = useWindowDimensions();
  const height = Math.min(85, (width - 96) / HEADER_ICONS.length);
  return (
    <View style={styles.icons}>
      {HEADER_ICONS.map(({ name, color }) => (
        <WebIcon key={name} name={name} color={color} height={height} />
      ))}
    </View>
  );
}

function Loading() {
  const t = useTranslations("Profile");
  return (
    <View style={styles.status}>
      <ActivityIndicator color={Brand.primary} />
      <Text style={styles.statusText}>{t("loading")}</Text>
    </View>
  );
}

function LoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => unknown;
}) {
  const t = useTranslations("App");
  const tProfile = useTranslations("Profile");
  const apiErrorMessage = useApiErrorMessage();
  return (
    <View style={styles.status}>
      <Text accessibilityRole="alert" style={styles.statusText}>
        {apiErrorMessage(error, tProfile("loadFailed"))}
      </Text>
      <ActionButton label={t("retry")} onPress={onRetry} />
    </View>
  );
}

// What the web keeps in its navigation menu; there even when the page failed to load.
function AccountActions() {
  const t = useTranslations("UserSettings");
  const locale = useLocale();
  const { signOut } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  return (
    <View style={styles.actions}>
      <ActionButton
        icon="history"
        label={t("history")}
        onPress={() => void openWeb("/history", locale)}
      />
      <ActionButton
        icon="logOut"
        label={t("signOut")}
        disabled={signingOut}
        onPress={() => {
          setSigningOut(true);
          void signOut();
        }}
      />
      <UpdateVersion color={Brand.forestDark} />
    </View>
  );
}

function ActionButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon?: WebIconName;
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => void onPress()}
      style={({ pressed }) => [
        styles.action,
        (pressed || disabled) && { opacity: 0.6 },
      ]}
    >
      {icon && <WebIcon name={icon} color={Brand.forestDark} width={18} />}
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.primary5,
  },
  content: {
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: BottomTabInset + 64,
  },
  language: {
    alignItems: "flex-end",
  },
  icons: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 16,
    marginBottom: 20,
  },
  sections: {
    gap: 24,
  },
  postsTitle: {
    marginTop: 24,
    marginBottom: 20,
    paddingHorizontal: 16,
    fontFamily: DDin.bold,
    fontSize: 28,
    lineHeight: 42,
    color: Brand.forestDark,
  },
  post: {
    width: "50%",
    alignItems: "center",
    paddingBottom: 16,
  },
  status: {
    alignItems: "center",
    gap: 12,
    paddingVertical: 32,
  },
  statusText: {
    textAlign: "center",
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.gray700,
  },
  actions: {
    alignItems: "center",
    gap: 12,
    paddingTop: 32,
  },
  action: {
    minWidth: 200,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  actionLabel: {
    fontFamily: DDin.bold,
    fontSize: 16,
    color: Brand.forestDark,
  },
});
