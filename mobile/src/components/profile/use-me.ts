import { useIsFocused } from "expo-router";
import { useEffect, useRef } from "react";
import useSWR, { useSWRConfig } from "swr";

import type { UserPost } from "@/components/profile/user-post-card";
import type { ListedWeave } from "@/components/profile/weave-card";
import { apiDelete, apiPost } from "@/lib/api";
import { useAuth, type SessionUser } from "@/lib/auth";
import { invalidateAllWeaves } from "@/lib/weave";

type ProfileFields = {
  bio: string;
  custom_name: string;
  contact_email: string | null;
  contact_phone: string | null;
};

type Member = {
  title?: string | null;
  location?: string | null;
  email?: string | null;
  /** JSON text or already parsed, depending on the column's type. */
  websites?: string | { url: string; type?: string }[] | null;
};

export type MemberValues = {
  title: string;
  location: string;
  website: string;
  email: string;
};

// GET /api/me (server/src/me.ts)
type Me = {
  profile: ProfileFields;
  stats: { postCount: number; weaveCount: number; points: number };
  posts: UserPost[];
  weaves: ListedWeave[];
  member: Member | null;
};

type Identity = Pick<SessionUser, "username" | "avatar_url">;

// The signed-in user's page: its data, and the edits. Every edit resolves once the server
// saved it and the screen shows it, and throws the API error otherwise.
export function useMe(user: SessionUser) {
  const { updateUser } = useAuth();
  const { mutate: mutateCache } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR<Me>("/api/me");

  // The tab stays mounted: coming back to it brings posts and Weaves made meanwhile.
  const isFocused = useIsFocused();
  const wasFocused = useRef(isFocused);
  useEffect(() => {
    if (isFocused && !wasFocused.current) void mutate();
    wasFocused.current = isFocused;
  }, [isFocused, mutate]);

  // The session keeps the name and photo from sign-in; this is what the database has, so a
  // photo changed on the website shows up here too.
  const identity = useSWR<Identity>(
    `/api/userprofile/public/${user.public_id}`,
    {
      onSuccess: ({ username, avatar_url }) => {
        if (
          username !== user.username ||
          (avatar_url ?? null) !== (user.avatar_url ?? null)
        ) {
          updateUser(user.userId, { username, avatar_url });
        }
      },
    },
  );

  function showIdentity(changes: Partial<Identity>) {
    updateUser(user.userId, changes);
    // Also discards a response still on its way with the old value.
    void identity.mutate((current) => current && { ...current, ...changes }, {
      revalidate: false,
    });
  }

  async function saveField<K extends keyof ProfileFields>(
    field: K,
    value: string,
  ) {
    await apiPost(`/api/userprofile/${field}`, { [field]: value });
    await mutate(
      (me) => me && { ...me, profile: { ...me.profile, [field]: value } },
      { revalidate: false },
    );
  }

  return {
    me: data,
    error,
    isLoading,
    // Includes /api/me: a weave card may hold newer data than the list.
    refresh: () =>
      Promise.all([invalidateAllWeaves(mutateCache), identity.mutate()]),
    saveField,
    async saveUsername(username: string) {
      await saveField("custom_name", username);
      showIdentity({ username });
    },
    async removeAvatar() {
      await apiDelete("/api/avatar");
      showIdentity({ avatar_url: null });
    },
    async saveMember({ website, ...fields }: MemberValues) {
      const websites = JSON.stringify(
        website ? [{ url: website, type: "personal" }] : [],
      );
      const updates = { ...fields, websites };
      await apiPost("/api/member", { updates });
      await mutate(
        (me) => me && { ...me, member: { ...me.member, ...updates } },
        {
          revalidate: false,
        },
      );
    },
  };
}

export function memberValues(member: Member): MemberValues {
  return {
    title: member.title ?? "",
    location: member.location ?? "",
    website: firstWebsite(member.websites),
    email: member.email ?? "",
  };
}

function firstWebsite(websites: Member["websites"]): string {
  if (typeof websites !== "string") return websites?.[0]?.url ?? "";
  try {
    return JSON.parse(websites)?.[0]?.url ?? "";
  } catch {
    return "";
  }
}
