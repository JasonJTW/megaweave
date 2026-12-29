import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocale, useTranslations } from "use-intl";

import { LoadError } from "@/components/chat/load-error";
import {
  ActionButton,
  FareRow,
  Orange,
  Panel,
  SandboxNotice,
} from "@/components/delivery/parts";
import { WebIcon } from "@/components/icons/web-icon";
import { PageHeader } from "@/components/page-header";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import { ApiError } from "@/lib/api";
import {
  deliveryView,
  useDeliveryOrder,
  VEHICLE_EMOJI,
  type DeliveryOrder,
  type DeliveryStage,
} from "@/lib/delivery";
import { webUrl } from "@/lib/open-web";

/** A delivery's progress, driver, route and fare, kept live. */
export function DeliveryTracking({ orderId }: { orderId: string }) {
  const t = useTranslations("Delivery");
  const insets = useSafeAreaInsets();
  const { order, error, refresh, cancel } = useDeliveryOrder(orderId);
  const [pulling, setPulling] = useState(false);

  async function pull() {
    setPulling(true);
    try {
      await refresh();
    } finally {
      setPulling(false);
    }
  }

  return (
    <View style={styles.screen}>
      <PageHeader>
        <Text accessibilityRole="header" style={styles.heading}>
          {t("title")}
        </Text>
        {order && <ShareButton order={order} />}
      </PageHeader>
      {order ? (
        <ScrollView
          testID="delivery"
          refreshControl={
            <RefreshControl refreshing={pulling} onRefresh={pull} />
          }
          contentContainerStyle={[
            styles.content,
            { paddingBottom: insets.bottom + 24 },
          ]}
        >
          <SandboxNotice />
          <Progress order={order} onCancel={cancel} />
          <DriverPanel order={order} />
          <Route order={order} />
          <Fare order={order} />
        </ScrollView>
      ) : (
        <View style={styles.status}>
          {error ? (
            <OrderError error={error} onRetry={() => void refresh()} />
          ) : (
            <ActivityIndicator color={Orange.main} />
          )}
        </View>
      )}
    </View>
  );
}

function OrderError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const t = useTranslations("Delivery");
  const reason =
    error instanceof ApiError
      ? error.status === 403
        ? "forbidden"
        : error.status === 404
          ? "notFound"
          : null
      : null;
  if (!reason) return <LoadError error={error} onRetry={onRetry} />;
  return (
    <>
      <Text style={styles.stage}>{t(`${reason}Title`)}</Text>
      <Text style={styles.text}>{t(`${reason}Body`)}</Text>
    </>
  );
}

function ShareButton({ order }: { order: DeliveryOrder }) {
  const t = useTranslations("Delivery");
  const locale = useLocale();
  // Lalamove's page is open to anyone with the link; ours only to the two sides.
  const url = order.shareLink ?? webUrl(`/delivery/${order.orderId}`, locale);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("shareLink")}
      onPress={() => void Share.share({ url, message: t("title") })}
      style={({ pressed }) => [styles.share, pressed && { opacity: 0.5 }]}
    >
      <WebIcon name="share2" color="#000000" width={24} />
    </Pressable>
  );
}

const STAGE_COLORS: Record<DeliveryStage, string> = {
  assigning: "#B45309",
  toPickup: "#1D4ED8",
  inTransit: "#4338CA",
  delivered: "#047857",
  cancelled: "#BE123C",
  expired: "#4B5563",
  rejected: "#BE123C",
};
const STEPS = ["created", "matching", "inTransit", "delivered"] as const;

function Progress({
  order,
  onCancel,
}: {
  order: DeliveryOrder;
  onCancel: () => Promise<void>;
}) {
  const t = useTranslations("Delivery");
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const [cancelling, setCancelling] = useState(false);
  const { stage, step, isCancellable } = deliveryView(order.status);
  const color = STAGE_COLORS[stage];

  async function cancel() {
    setCancelling(true);
    try {
      await onCancel();
      toast(t("cancelled"));
    } catch (error) {
      toast(apiErrorMessage(error, t("cancelFailed")), "error");
    } finally {
      setCancelling(false);
    }
  }

  const confirmCancel = () =>
    Alert.alert(t("cancelDialogTitle"), t("cancelDialogBody"), [
      { text: t("keepOrder"), style: "cancel" },
      {
        text: t("confirmCancel"),
        style: "destructive",
        onPress: () => void cancel(),
      },
    ]);

  return (
    <Panel>
      <View style={styles.badgeRow}>
        <Text style={[styles.badge, { color, borderColor: color }]}>
          {t(`stages.${stage}.badge`)}
        </Text>
        <Text style={styles.number} numberOfLines={1}>
          {t("orderNumber")} #{order.orderId}
        </Text>
      </View>
      <View accessibilityLiveRegion="polite">
        <Text style={styles.stage}>{t(`stages.${stage}.label`)}</Text>
        <Text style={styles.text}>{t(`stages.${stage}.desc`)}</Text>
      </View>
      {step > 0 && (
        <View style={styles.steps}>
          {STEPS.map((name, i) => {
            const isDone = step > i;
            return (
              <View key={name} style={styles.step}>
                <View style={[styles.bar, isDone && styles.barDone]} />
                <Text
                  style={[styles.stepLabel, isDone && { color: "#111827" }]}
                >
                  {t(`steps.${name}`)}
                </Text>
              </View>
            );
          })}
        </View>
      )}
      {/* The map with the driver on it: the app has none of its own. */}
      {order.shareLink && (
        <ActionButton
          icon="location"
          label={t("officialTracking")}
          onPress={() =>
            void WebBrowser.openBrowserAsync(order.shareLink as string)
          }
        />
      )}
      {isCancellable && (
        <ActionButton
          kind="danger"
          label={cancelling ? t("cancelling") : t("cancelOrder")}
          busy={cancelling}
          onPress={confirmCancel}
        />
      )}
    </Panel>
  );
}

function DriverPanel({ order }: { order: DeliveryOrder }) {
  const t = useTranslations("Delivery");
  const { driver } = order;
  if (!driver) {
    // Nobody is looking for a driver any more once the order has ended.
    if (deliveryView(order.status).isFinal) return null;
    return (
      <Panel title={t("matchingTitle")}>
        <Text style={styles.text}>{t("matchingBody")}</Text>
      </Panel>
    );
  }
  const phone = driver.phone.replace(/[^\d+]/g, "");
  return (
    <Panel title={t("driverInfo")}>
      <View>
        <Text style={styles.driver}>{driver.name || t("driverFallback")}</Text>
        <Text style={styles.text}>
          {t("plate", { plate: driver.plateNumber || t("platePending") })}
        </Text>
        <Text style={styles.text}>{driver.phone}</Text>
      </View>
      {phone !== "" && (
        <View style={styles.contact}>
          <View style={styles.contactButton}>
            <ActionButton
              kind="pay"
              label={t("call")}
              onPress={() => void Linking.openURL(`tel:${phone}`)}
            />
          </View>
          <View style={styles.contactButton}>
            <ActionButton
              kind="plain"
              label={t("sms")}
              onPress={() => void Linking.openURL(`sms:${phone}`)}
            />
          </View>
        </View>
      )}
    </Panel>
  );
}

function Route({ order }: { order: DeliveryOrder }) {
  const t = useTranslations("Delivery");
  const origin = order.stops[0];
  const destination = order.stops.at(-1);
  return (
    <Panel title={t("routeTitle")}>
      <View>
        <Text style={styles.stopLabel}>{t("pickupAddress")}</Text>
        <Text style={styles.address} selectable>
          {origin?.address || t("pickupFallback")}
        </Text>
        {origin?.name && (
          <Text style={styles.text}>
            {t("contact", { name: origin.name, phone: origin.phone ?? "" })}
          </Text>
        )}
      </View>
      <View>
        <Text style={styles.stopLabel}>{t("dropoffAddress")}</Text>
        <Text style={styles.address} selectable>
          {destination?.address || t("dropoffFallback")}
        </Text>
        {destination?.name && (
          <Text style={styles.text}>
            {t("recipient", {
              name: destination.name,
              phone: destination.phone ?? "",
            })}
          </Text>
        )}
      </View>
    </Panel>
  );
}

function Fare({ order }: { order: DeliveryOrder }) {
  const t = useTranslations("Delivery");
  const tLalamove = useTranslations("Lalamove");
  const type = order.serviceType ?? "";
  const quoted = `vehicles.${type}.name` as "vehicles.VAN.name";
  const other = `vehicles.${type}` as "vehicles.TRUCK500";
  const vehicle = tLalamove.has(quoted)
    ? tLalamove(quoted)
    : t.has(other)
      ? t(other)
      : type;
  return (
    <Panel title={t("fareTitle")}>
      <Text style={styles.total}>
        {t("price", { amount: Number(order.priceBreakdown.total) || 0 })}
      </Text>
      {type !== "" && (
        <FareRow
          label={t("vehicle")}
          value={`${VEHICLE_EMOJI[type] ?? "🚛"} ${vehicle}`}
        />
      )}
    </Panel>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#F5F4F3",
  },
  heading: {
    flex: 1,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 19,
    color: "#111827",
  },
  share: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  status: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 24,
  },
  content: {
    gap: 16,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  badge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 2,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 13,
  },
  number: {
    flex: 1,
    fontFamily: DDin.regular,
    fontSize: 12,
    color: "#6B7280",
  },
  stage: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 18,
    lineHeight: 26,
    color: "#111827",
  },
  text: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: "#4B5563",
  },
  steps: {
    flexDirection: "row",
    gap: 6,
  },
  step: {
    flex: 1,
    gap: 6,
  },
  bar: {
    height: 5,
    borderRadius: 3,
    backgroundColor: "#E5E7EB",
  },
  barDone: {
    backgroundColor: Orange.button,
  },
  stepLabel: {
    textAlign: "center",
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 12,
    color: "#6B7280",
  },
  driver: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 17,
    lineHeight: 24,
    color: "#111827",
  },
  contact: {
    flexDirection: "row",
    gap: 10,
  },
  contactButton: {
    flex: 1,
  },
  stopLabel: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 13,
    lineHeight: 19,
    color: "#6B7280",
  },
  address: {
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 15,
    lineHeight: 22,
    color: Brand.gray800,
  },
  total: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 24,
    color: Orange.main,
  },
});
