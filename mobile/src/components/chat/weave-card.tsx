import { Image } from "expo-image";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useLocale, useTranslations } from "use-intl";

import { WeaveActions } from "@/components/chat/weave-actions";
import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";
import { useDisplayName } from "@/i18n/display";
import type { WeaveStart } from "@/lib/chat-message";
import { imageUrl } from "@/lib/images";
import { openWeb } from "@/lib/open-web";
import {
  canBookDelivery,
  useWeave,
  weaveStatusKey,
  type Weave,
  type WeaveHintKey,
  type WeaveRole,
  type WeaveStatusKey,
} from "@/lib/weave";

const AMBER = { backgroundColor: "#FEF3C7", color: "#92400E" };
const GRAY = { backgroundColor: "#EAEAEA", color: "#7C7C7C" };
const STATUS_COLORS: Record<
  WeaveStatusKey,
  { backgroundColor: string; color: string }
> = {
  newRequest: AMBER,
  requestSent: AMBER,
  weaved: { backgroundColor: "#E2E7E0", color: "#3B6232" },
  weaving: { backgroundColor: "#F5E6D3", color: "#CB5E32" },
  declined: { backgroundColor: "#FEE2E2", color: "#991B1B" },
  withdrawn: GRAY,
  cancelled: GRAY,
};

/** A Weave in the chat: its state, the other party, and what the viewer can do now. */
export function WeaveCard({
  weaveId,
  start,
  highlighted,
}: {
  weaveId: number | string;
  /** What the chat message says, shown until the Weave is loaded. */
  start: WeaveStart;
  highlighted: boolean;
}) {
  const t = useTranslations("WeaveCard");
  const locale = useLocale();
  const { weave, view, isProcessing, perform } = useWeave(weaveId);
  const statusKey =
    view.statusKey ?? weaveStatusKey("requested", start.isPostAuthor);
  const role = weave?.viewer?.role ?? start.fallbackRole;
  const title =
    weave?.post_title ||
    (start.itemTitle && start.itemTitle.toLowerCase() !== "all"
      ? start.itemTitle
      : t("fallbackTitle"));
  const image = imageUrl(start.imageKey);
  const postId = weave?.post?.public_id;

  return (
    <View
      testID={`weave-card-${weaveId}`}
      style={[styles.card, highlighted && styles.highlighted]}
    >
      <View style={styles.top}>
        <View style={styles.thumbnail}>
          {image ? (
            <Image
              source={image}
              accessibilityLabel={title}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <Text style={styles.noImage}>{t("noImage")}</Text>
          )}
        </View>
        <View style={styles.summary}>
          <View style={styles.headingRow}>
            <Text style={styles.heading}>
              {t("chatHeading", {
                viewer: start.isPostAuthor ? "author" : "initiator",
              })}
            </Text>
            {statusKey && <StatusBadge statusKey={statusKey} />}
          </View>
          <View style={styles.divider} />
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.quantityRow}>
            <ItemSummary weave={weave} start={start} role={role} />
            {postId && (
              <Pressable
                accessibilityRole="link"
                hitSlop={8}
                onPress={() => void openWeb(`/item/${postId}`, locale)}
              >
                <Text style={styles.viewPost}>{t("viewPost")}</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>

      <OtherParty weave={weave} role={role} hintKey={view.hintKey}>
        <WeaveActions
          view={view}
          role={weave?.viewer?.role ?? null}
          status={weave?.status}
          isProcessing={isProcessing}
          perform={perform}
        />
      </OtherParty>
      {postId && canBookDelivery(weave) && <DeliveryLink postId={postId} />}
    </View>
  );
}

function StatusBadge({ statusKey }: { statusKey: WeaveStatusKey }) {
  const t = useTranslations("WeaveCard");
  const { backgroundColor, color } = STATUS_COLORS[statusKey];
  return (
    <View style={[styles.badge, { backgroundColor }]}>
      <WebIcon name="weaving" color={color} width={12} />
      <Text style={[styles.badgeText, { color }]}>
        {t(`status.${statusKey}`)}
      </Text>
    </View>
  );
}

/** "Request Qty: 2", "Offer all items", ... */
function ItemSummary({
  weave,
  start,
  role,
}: {
  weave: Weave | undefined;
  start: WeaveStart;
  role: WeaveRole | undefined;
}) {
  const t = useTranslations("WeaveCard");
  const direction = role === "giver" ? "give" : "receive";
  const items = weave?.items ?? [];
  const total = items.reduce((sum, i) => sum + (Number(i.quantity) || 1), 0);
  const startTitle = start.itemTitle.toLowerCase();
  const isAll =
    startTitle === "all" ||
    startTitle.startsWith("all items") ||
    (items.length > 0 && items.every((item) => item.item_id === null));

  let text: string;
  if (isAll) text = t("chatSummary.all", { direction });
  else if (items.length > 1) {
    text = t("chatSummary.multiple", { direction, types: items.length, total });
  } else {
    text = t("chatSummary.single", {
      direction,
      quantity: total > 0 ? total : start.quantity,
    });
  }
  return <Text style={styles.quantity}>{text}</Text>;
}

function OtherParty({
  weave,
  role,
  hintKey,
  children,
}: {
  weave: Weave | undefined;
  role: WeaveRole | undefined;
  hintKey: WeaveHintKey | null;
  children: React.ReactNode;
}) {
  const t = useTranslations("WeaveCard");
  const displayName = useDisplayName();
  const otherRole = role === "giver" ? "receiver" : "giver";
  const roleLabel = t(`role.${otherRole}`);
  const known = weave?.viewer?.role ? weave : undefined;
  const name = known ? displayName(known[`${otherRole}_name`]) : roleLabel;
  const avatar = known?.[`${otherRole}_avatar`];

  return (
    <View style={styles.party}>
      <View style={styles.avatar}>
        {avatar ? (
          <Image source={avatar} style={StyleSheet.absoluteFill} />
        ) : (
          <WebIcon name="user" color="#4B5563" width={20} />
        )}
      </View>
      <View style={styles.partyText}>
        <Text style={styles.partyName}>{name}</Text>
        <Text style={styles.partyRole}>{roleLabel}</Text>
        {/* The unit an organisation's item goes to (ADR 0004). */}
        {weave?.receiver_org_unit && (
          <Text style={styles.partyRole}>
            {t("receiverUnit", { unit: weave.receiver_org_unit.name })}
          </Text>
        )}
        {hintKey && (
          <Text style={[styles.hint, { color: hintColor(hintKey) }]}>
            {t(`hint.${hintKey}`, { name })}
          </Text>
        )}
      </View>
      {children}
    </View>
  );
}

function hintColor(key: WeaveHintKey): string {
  if (key.startsWith("requested")) return "#D97706";
  if (key.startsWith("approved.waiting")) return "#2563EB";
  return key.includes("Please") ? "#16A34A" : "#F97316";
}

// The web quotes and books a Lalamove delivery right here; the app opens it on the post's
// page, where `expand=1` unfolds the quotation.
function DeliveryLink({ postId }: { postId: string }) {
  const t = useTranslations("Lalamove.quotation");
  const locale = useLocale();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => void openWeb(`/item/${postId}?expand=1`, locale)}
      style={({ pressed }) => [styles.delivery, pressed && { opacity: 0.6 }]}
    >
      <Text style={styles.deliveryTitle}>{t("headerTitle")}</Text>
      <Text style={styles.deliveryAction}>{t("expand")}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    padding: 12,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: "transparent",
    backgroundColor: Brand.white,
  },
  highlighted: {
    borderColor: "rgba(59,98,50,0.4)",
  },
  top: {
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
    backgroundColor: "rgba(234,235,230,0.5)",
  },
  noImage: {
    fontFamily: DDin.regular,
    fontSize: 12,
    color: Brand.primary75,
  },
  summary: {
    flex: 1,
  },
  headingRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  heading: {
    flexShrink: 1,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 20,
    lineHeight: 30,
    color: Brand.primary,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  badgeText: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 14,
    lineHeight: 21,
  },
  divider: {
    marginVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#C4D0C2",
  },
  title: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 14,
    lineHeight: 21,
    color: "#222222",
  },
  quantityRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 6,
  },
  quantity: {
    flexShrink: 1,
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 21,
    color: Brand.primary75,
  },
  viewPost: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 12,
    color: Brand.primary,
  },
  party: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 16,
    backgroundColor: Brand.primary5,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.gray300,
  },
  partyText: {
    flex: 1,
  },
  partyName: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 16,
    color: "#222222",
  },
  partyRole: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 21,
    color: "#666666",
  },
  hint: {
    marginTop: 4,
    fontFamily: DDin.medium,
    fontSize: 12,
    lineHeight: 16,
  },
  delivery: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#FFEDD5",
    backgroundColor: "#FFF7ED",
  },
  deliveryTitle: {
    flexShrink: 1,
    fontFamily: DDin.semibold,
    fontSize: 14,
    color: Brand.gray800,
  },
  deliveryAction: {
    fontFamily: DDin.medium,
    fontSize: 13,
    color: "#EA580C",
  },
});
