import { router } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import useSWR from "swr";
import { useTranslations } from "use-intl";

import { LoadError } from "@/components/chat/load-error";
import { PageHeader } from "@/components/page-header";
import { Card, LINE } from "@/components/profile/card";
import {
  FoldingSection,
  SectionEmpty,
} from "@/components/profile/folding-section";
import {
  ProfilePhoto,
  Role,
  Stats,
  type ProfileStats,
} from "@/components/profile/identity";
import { LinkedText } from "@/components/profile/linked-text";
import {
  UserPostCard,
  type UserPost,
} from "@/components/profile/user-post-card";
import { Brand, DDin } from "@/constants/brand";
import type { SessionUser } from "@/lib/auth";

// GET /api/userprofile/public/:uuid
type Profile = {
  username: string;
  avatar_url?: string | null;
  role: SessionUser["role"];
  bio?: string | null;
};
// GET /api/user/stats/public/:uuid
type StatsAndPosts = ProfileStats & { posts: UserPost[] };

/** Someone's public page, laid out like the web's mobile /profile/:uuid. */
export function PublicProfile({ publicId }: { publicId: string }) {
  const t = useTranslations("Profile");
  const insets = useSafeAreaInsets();
  const profile = useSWR<Profile>(`/api/userprofile/public/${publicId}`);
  const stats = useSWR<StatsAndPosts>(`/api/user/stats/public/${publicId}`);
  const [pulling, setPulling] = useState(false);
  const refresh = () => Promise.all([profile.mutate(), stats.mutate()]);

  async function pull() {
    setPulling(true);
    try {
      await refresh();
    } finally {
      setPulling(false);
    }
  }

  if (!profile.data) {
    return (
      <View style={styles.screen}>
        <PageHeader />
        <View style={styles.status}>
          {profile.error ? (
            <LoadError error={profile.error} onRetry={() => void refresh()} />
          ) : (
            <ActivityIndicator color={Brand.primary} />
          )}
        </View>
      </View>
    );
  }

  const { username, avatar_url: avatarUrl, role, bio } = profile.data;
  return (
    <View style={styles.screen}>
      <PageHeader />
      <ScrollView
        testID="public-profile"
        refreshControl={
          <RefreshControl refreshing={pulling} onRefresh={pull} />
        }
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + 24 },
        ]}
      >
        <View style={styles.card}>
          <ProfilePhoto username={username} url={avatarUrl} />
          <Text
            accessibilityRole="header"
            style={styles.name}
            numberOfLines={2}
          >
            {username}
          </Text>
          <Role role={role} contributorText={t("contributor")} />
          {stats.data && <Stats stats={stats.data} />}
        </View>
        <Card icon="user" title={t("aboutMe")} titleSize={24}>
          {bio ? (
            <LinkedText text={bio} selectable style={styles.bio} />
          ) : (
            <Text style={[styles.bio, styles.noBio]}>{t("noBio")}</Text>
          )}
        </Card>
        {stats.data ? (
          <View>
            <Posts kind="share" posts={stats.data.posts} />
            <Posts kind="wish" posts={stats.data.posts} />
          </View>
        ) : stats.error ? (
          <LoadError error={stats.error} onRetry={() => void stats.mutate()} />
        ) : (
          <ActivityIndicator color={Brand.primary} />
        )}
      </ScrollView>
    </View>
  );
}

function Posts({ kind, posts }: { kind: "share" | "wish"; posts: UserPost[] }) {
  const t = useTranslations("Drawer");
  const [expanded, setExpanded] = useState(true);
  const shown = posts.filter((post) => post.type === kind);
  return (
    <FoldingSection
      title={t(kind)}
      expanded={expanded}
      onToggle={() => setExpanded(!expanded)}
    >
      {shown.length === 0 ? (
        <SectionEmpty>{t("empty", { kind })}</SectionEmpty>
      ) : (
        <View style={styles.grid}>
          {shown.map((post) => (
            <View key={post.id} style={styles.post}>
              <UserPostCard post={post} onPress={openPost} />
            </View>
          ))}
        </View>
      )}
    </FoldingSection>
  );
}

const openPost = (post: UserPost) => router.push(`/item/${post.public_id}`);

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.primary5,
  },
  status: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    gap: 24,
    paddingHorizontal: 24,
    paddingTop: 8,
  },
  card: {
    alignItems: "center",
    borderRadius: 30,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: Brand.white,
    padding: 24,
  },
  name: {
    marginTop: 12,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 20,
    lineHeight: 30,
    textAlign: "center",
    color: "#222222",
  },
  bio: {
    marginTop: 12,
    fontFamily: DDin.medium,
    fontSize: 16,
    lineHeight: 26,
    color: Brand.primary,
  },
  noBio: {
    fontStyle: "italic",
    color: "#6B7280",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  post: {
    width: "50%",
    alignItems: "center",
    paddingBottom: 16,
  },
});
