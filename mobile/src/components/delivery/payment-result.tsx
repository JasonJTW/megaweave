import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import {
  ActionButton,
  Orange,
  Panel,
  SandboxNotice,
} from "@/components/delivery/parts";
import { goBack, PageHeader } from "@/components/page-header";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import { API_BASE_URL } from "@/lib/api";
import { isPending, usePaymentStatus } from "@/lib/delivery";

const PAYMENT_PATH = /^\/api\/payments\/pay\/[\w-]{43}$/;
/** How long "please wait" is believable; it goes on asking after that. */
const PATIENCE_MS = 8_000;
const SHOW_SUCCESS_MS = 1500;

/** Takes the payment in the in-app browser, then shows what became of it. */
export function PaymentResult({
  tradeNo,
  paymentPath,
}: {
  tradeNo?: string;
  /** From `checkout`; the page opens once, on arrival. */
  paymentPath?: string;
}) {
  const t = useTranslations("PaymentResult");
  const apiErrorMessage = useApiErrorMessage();
  const toPay = paymentPath !== undefined && PAYMENT_PATH.test(paymentPath);
  const [isPaying, setIsPaying] = useState(toPay);
  const { payment, error } = usePaymentStatus(tradeNo);
  const outcome = payment?.outcome;
  const isWaiting = !outcome || isPending(outcome);
  const waitedLong = useWaitedLong(isWaiting && !isPaying, outcome);

  const opened = useRef(false);
  useEffect(() => {
    if (!toPay || opened.current) return;
    opened.current = true;
    WebBrowser.openBrowserAsync(API_BASE_URL + paymentPath)
      .catch((failure) => console.warn("Could not open the payment", failure))
      .finally(() => setIsPaying(false));
  }, [toPay, paymentPath]);

  // Paid, or refused: there is nothing left to do in the browser.
  const isSettled = outcome !== undefined && outcome !== "AWAITING_PAYMENT";
  useEffect(() => {
    if (isSettled && isPaying) void WebBrowser.dismissBrowser();
  }, [isSettled, isPaying]);

  const orderId = payment?.lalamoveOrderId;
  const isDispatched = outcome === "DISPATCHED" && Boolean(orderId);
  const showOrder = () => {
    // The order takes the place of the form it was made with.
    if (toPay && router.canDismiss()) router.dismiss();
    router.replace(`/delivery/${orderId}`);
  };
  const showOrderSoon = useRef(showOrder);
  useEffect(() => {
    showOrderSoon.current = showOrder;
  });
  useEffect(() => {
    if (!isDispatched || isPaying) return;
    const timer = setTimeout(() => showOrderSoon.current(), SHOW_SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [isDispatched, isPaying]);

  const amount = payment?.amount ?? 0;
  const view = !tradeNo
    ? { title: t("stillConfirmingTitle"), body: t("awaitingPaymentBody") }
    : error && !outcome
      ? { title: t("checkFailed"), body: apiErrorMessage(error) }
      : isWaiting && !waitedLong
        ? outcome === "PLACING"
          ? { title: t("placingTitle"), body: t("placingBody"), busy: true }
          : { title: t("checkingTitle"), body: t("checkingBody"), busy: true }
        : outcome === "PLACING"
          ? { title: t("stillConfirmingTitle"), body: t("stillConfirmingBody") }
          : isWaiting
            ? {
                title: t("stillConfirmingTitle"),
                body: t("awaitingPaymentBody"),
              }
            : outcome === "DISPATCHED"
              ? { title: t("paidTitle"), body: t("paidMatched") }
              : outcome === "REFUNDING"
                ? {
                    title: t("dispatchFailedTitle"),
                    body: t("dispatchFailedBody", { amount }),
                  }
                : outcome === "REFUNDED"
                  ? {
                      title: t("refundedTitle"),
                      body: t("refundedBody", { amount }),
                    }
                  : { title: t("unpaidTitle"), body: t("unpaidBody") };

  return (
    <View style={styles.screen}>
      <PageHeader />
      <ScrollView contentContainerStyle={styles.content}>
        <Panel>
          {view.busy && <ActivityIndicator size="large" color={Orange.main} />}
          <Text accessibilityRole="header" style={styles.title}>
            {view.title}
          </Text>
          <Text accessibilityLiveRegion="polite" style={styles.body}>
            {view.body}
          </Text>
          {tradeNo && (
            <Text style={styles.tradeNo} selectable>
              {t("tradeNo", { tradeNo })}
            </Text>
          )}
          {isDispatched ? (
            <ActionButton label={t("goTracking")} onPress={showOrder} />
          ) : (
            !view.busy && (
              <>
                {toPay && outcome !== "PLACING" && (
                  <ActionButton label={t("retry")} onPress={goBack} />
                )}
                <ActionButton
                  kind="plain"
                  label={t("home")}
                  onPress={() => router.dismissTo("/")}
                />
              </>
            )
          )}
        </Panel>
        <SandboxNotice />
      </ScrollView>
    </View>
  );
}

/** Whether it has been waiting for a while, counted anew for each `stage`. */
function useWaitedLong(isWaiting: boolean, stage: string | undefined) {
  const [longFor, setLongFor] = useState<string>();
  const key = `${isWaiting}:${stage}`;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setLongFor(key), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [isWaiting, key]);
  return isWaiting && longFor === key;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#F5F4F3",
  },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    gap: 16,
    padding: 16,
    paddingBottom: 80,
  },
  title: {
    textAlign: "center",
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 22,
    lineHeight: 30,
    color: "#111827",
  },
  body: {
    textAlign: "center",
    fontFamily: DDin.regular,
    fontSize: 15,
    lineHeight: 22,
    color: "#4B5563",
  },
  tradeNo: {
    textAlign: "center",
    fontFamily: DDin.regular,
    fontSize: 13,
    color: Brand.gray700,
  },
});
