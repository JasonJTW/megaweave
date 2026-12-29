import { Image } from "expo-image";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import type { UserPost } from "@/components/profile/user-post-card";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage, useDisplayName } from "@/i18n/display";
import { imageUrl, postImageKeys } from "@/lib/images";
import {
  useWeave,
  type Weave,
  type WeaveCommand,
  type WeaveHintKey,
} from "@/lib/weave";

/** A weave as GET /api/me lists it. */
export type ListedWeave = Weave & {
  conversation_id?: number | null;
  post: UserPost & { content?: string | null; username?: string | null };
};

const BADGE = {
  newRequest: { background: "#FEF3C7", color: "#92400E" },
  requestSent: { background: "#FEF3C7", color: "#92400E" },
  weaving: { background: "#F5E6D3", color: "#CB5E32" },
  weaved: { background: "#E2E7E0", color: "#3B6232" },
  declined: { background: "#FEE2E2", color: "#991B1B" },
  withdrawn: { background: "#EAEAEA", color: "#7C7C7C" },
  cancelled: { background: "#EAEAEA", color: "#7C7C7C" },
};

const MAX_ITEMS = 2;

// One exchange the user takes part in (the web's WeavingCard): the post, the other side,
// and what the user can do next.
export function WeaveCard({
  weave: listed,
  highlighted,
  onPress,
}: {
  weave: ListedWeave;
  highlighted: boolean;
  onPress: (weave: ListedWeave) => void;
}) {
  const t = useTranslations("WeaveCard");
  const displayName = useDisplayName();
  const {
    weave = listed,
    view,
    isProcessing,
    perform,
  } = useWeave(listed.id, listed);
  const { post } = listed;
  const { viewer } = weave;
  const isGiver = viewer?.role === "giver";
  const other = isGiver
    ? { name: weave.receiver_name, avatar: weave.receiver_avatar }
    : { name: weave.giver_name, avatar: weave.giver_avatar };
  const name = displayName(viewer?.role ? other.name : post.username);
  // The server empties the title once the viewer can no longer see the post.
  const title = post.title || t("unavailablePost");
  const items = weave.items ?? [];
  const badge = view.statusKey && BADGE[view.statusKey];

  return (
    <View
      style={[styles.card, highlighted && styles.highlighted]}
      testID={`weave-${weave.id}`}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => onPress(listed)}
        style={({ pressed }) => [styles.summary, pressed && { opacity: 0.7 }]}
      >
        <Thumbnail post={post} />
        <View style={styles.info}>
          <View style={styles.top}>
            <Text style={styles.name}>{name}</Text>
            {badge && (
              <View
                style={[styles.badge, { backgroundColor: badge.background }]}
              >
                <WebIcon name="weaving" color={badge.color} width={12} />
                <Text style={[styles.badgeText, { color: badge.color }]}>
                  {t(`status.${view.statusKey!}`)}
                </Text>
              </View>
            )}
          </View>
          <View style={styles.divider} />
          <Text style={styles.title} numberOfLines={1}>
            {post.content ? `${title}: ${post.content}` : title}
          </Text>
          {items.slice(0, MAX_ITEMS).map((item, index) => (
            <View key={item.id ?? index} style={styles.item}>
              <Text style={styles.itemTitle} numberOfLines={1}>
                {item.title ||
                  (item.item_id === null ? t("allItems") : t("item"))}
              </Text>
              <Text style={styles.quantity}>*{item.quantity}</Text>
            </View>
          ))}
          {items.length > MAX_ITEMS && (
            <Text style={styles.quantity}>......</Text>
          )}
        </View>
      </Pressable>

      {viewer?.role && (
        <View style={styles.other}>
          <Avatar name={name} url={other.avatar} size={36} />
          <View style={styles.otherText}>
            <Text style={styles.otherName}>{name}</Text>
            <Text style={styles.otherRole}>
              {t(isGiver ? "role.receiver" : "role.giver")}
            </Text>
            {weave.receiver_org_unit && (
              <Text style={styles.otherRole}>
                {t("receiverUnit", { unit: weave.receiver_org_unit.name })}
              </Text>
            )}
            {view.hintKey && <Hint hintKey={view.hintKey} name={name} />}
          </View>
          <WeaveActions
            isReceiver={viewer.role === "receiver"}
            commands={[...view.actions]}
            confirmed={weave.status === "approved" && view.hasIConfirmed}
            busy={isProcessing}
            perform={perform}
          />
        </View>
      )}
    </View>
  );
}

function Thumbnail({ post }: { post: UserPost }) {
  const t = useTranslations("WeaveCard");
  const source = imageUrl(postImageKeys(post)[0], "thumb");
  return (
    <View style={styles.thumbnail}>
      {source ? (
        <Image
          source={source}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
        />
      ) : (
        <Text style={styles.noImage}>{t("noImage")}</Text>
      )}
    </View>
  );
}

function Hint({ hintKey: key, name }: { hintKey: WeaveHintKey; name: string }) {
  const t = useTranslations("WeaveCard");
  const color = key.startsWith("requested")
    ? "#D97706"
    : key.startsWith("approved.waiting")
      ? "#2563EB"
      : key.includes("Please")
        ? "#16A34A"
        : "#F97316";
  return (
    <Text style={[styles.hint, { color }]}>{t(`hint.${key}`, { name })}</Text>
  );
}

// The commands the server offers this user, as icon buttons.
function WeaveActions({
  isReceiver,
  commands,
  confirmed,
  busy,
  perform,
}: {
  isReceiver: boolean;
  commands: WeaveCommand[];
  confirmed: boolean;
  busy: boolean;
  perform: ReturnType<typeof useWeave>["perform"];
}) {
  const t = useTranslations("WeaveCard");
  const tCommon = useTranslations("UserSettings");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();

  const prompts = {
    approve: null,
    decline: "prompts.decline",
    withdraw: "prompts.withdraw",
    cancel: "prompts.cancel",
    confirm: isReceiver ? "prompts.confirmReceipt" : "prompts.confirmHandover",
  } as const;
  const failures = {
    approve: "toast.approveFailed",
    decline: "toast.declineFailed",
    withdraw: "toast.withdrawFailed",
    cancel: "toast.cancelFailed",
    confirm: "toast.confirmFailed",
  } as const;

  async function run(command: WeaveCommand) {
    try {
      const result = await perform(command);
      if (!result) return;
      const done = {
        approve: "toast.approved",
        decline: "toast.declined",
        withdraw: "toast.withdrawn",
        cancel: "toast.cancelled",
        confirm:
          result.newStatus === "completed"
            ? "toast.completed"
            : "toast.confirmedWaiting",
      } as const;
      toast(t(done[command]));
    } catch (error) {
      toast(apiErrorMessage(error, t(failures[command])), "error");
    }
  }

  function ask(command: WeaveCommand) {
    const prompt = prompts[command];
    if (!prompt) {
      void run(command);
      return;
    }
    Alert.alert(t(`actions.${command}`), t(prompt), [
      { text: tCommon("cancel"), style: "cancel" },
      {
        text: t(`actions.${command}`),
        style: command === "confirm" ? "default" : "destructive",
        onPress: () => void run(command),
      },
    ]);
  }

  return (
    <View style={styles.actions}>
      {confirmed && (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={t("actions.confirmed")}
        >
          <WebIcon name="accept" color="#22C55E" width={18} />
        </View>
      )}
      {commands.map((command) => (
        <Pressable
          key={command}
          accessibilityRole="button"
          accessibilityLabel={t(`actions.${command}`)}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          hitSlop={8}
          onPress={() => ask(command)}
          style={({ pressed }) => (pressed || busy) && { opacity: 0.5 }}
        >
          <WebIcon
            name={
              command === "approve" || command === "confirm"
                ? "accept"
                : "cancel"
            }
            color={Brand.forestDark}
            width={18}
          />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    backgroundColor: Brand.white,
    padding: 12,
    gap: 12,
  },
  highlighted: {
    borderWidth: 2,
    borderColor: Brand.gold,
  },
  summary: {
    flexDirection: "row",
    gap: 12,
  },
  thumbnail: {
    width: 72,
    height: 72,
    borderRadius: 16,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.secondary,
  },
  noImage: {
    fontFamily: DDin.regular,
    fontSize: 12,
    color: Brand.primary75,
  },
  info: {
    flex: 1,
  },
  top: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  name: {
    flexShrink: 1,
    fontFamily: DDin.bold,
    fontSize: 20,
    lineHeight: 28,
    color: Brand.primary,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: {
    fontFamily: DDin.bold,
    fontSize: 14,
    lineHeight: 21,
  },
  divider: {
    height: 1,
    marginVertical: 8,
    backgroundColor: LINE,
  },
  title: {
    fontFamily: DDin.bold,
    fontSize: 14,
    color: "#222222",
  },
  item: {
    marginTop: 4,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  itemTitle: {
    flexShrink: 1,
    fontFamily: DDin.regular,
    fontSize: 14,
    color: "#222222",
  },
  quantity: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.primary75,
  },
  other: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 16,
    backgroundColor: Brand.primary5,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  otherText: {
    flex: 1,
  },
  otherName: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: "#222222",
  },
  otherRole: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: "#666666",
  },
  hint: {
    marginTop: 4,
    fontFamily: DDin.medium,
    fontSize: 12,
    lineHeight: 16,
  },
  actions: {
    flexDirection: "row",
    gap: 16,
  },
});
