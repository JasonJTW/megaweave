import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { FareRow, Orange, Panel } from "@/components/delivery/parts";
import { DDin } from "@/constants/brand";
import { isExpired, type Quote } from "@/lib/delivery";

/** Whether the quote has run out, changing at the moment it does. */
export function useIsExpired(quote: Quote | undefined): boolean {
  const [expiredId, setExpiredId] = useState<string>();
  const id = quote?.quotationId;
  const expiresAt = quote && new Date(quote.expiresAt).getTime();
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(
      () => setExpiredId(id),
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [id, expiresAt]);
  return id !== undefined && expiredId === id;
}

/** The fare, what it is made of, and how long it holds. */
export function QuoteSummary({ quote }: { quote: Quote }) {
  const t = useTranslations("Lalamove");
  const { total, base, extraMileage, surcharge } = quote.priceBreakdown;
  const [pickup, dropoff] = quote.stops ?? [];
  const meters = Number(quote.distance?.value || 0);
  return (
    <Panel>
      <View style={styles.top}>
        <View>
          <Text style={styles.label}>{t("summary.estimatedFare")}</Text>
          <Text style={styles.total}>NT$ {total}</Text>
        </View>
        <View style={styles.trip}>
          {quote.durationMins !== undefined && (
            <Text style={styles.label}>
              {t("summary.approxDeliveryTime", { minutes: quote.durationMins })}
            </Text>
          )}
          {meters > 0 && (
            <Text style={styles.label}>
              {t("summary.distance", { km: (meters / 1000).toFixed(1) })}
            </Text>
          )}
        </View>
      </View>
      {pickup && dropoff && (
        <View>
          <Text style={styles.label}>
            {t("summary.pickup")}
            {pickup.address}
          </Text>
          <Text style={styles.label}>
            {t("summary.dropoff")}
            {dropoff.address}
          </Text>
        </View>
      )}
      {base && <FareRow label={t("summary.baseFare")} value={`NT$ ${base}`} />}
      {Number(extraMileage) > 0 && (
        <FareRow
          label={t("summary.extraMileageFare")}
          value={`NT$ ${extraMileage}`}
        />
      )}
      {Number(surcharge) > 0 && (
        <FareRow
          label={t("summary.surchargeFare")}
          value={`NT$ ${surcharge}`}
        />
      )}
      <Countdown key={quote.quotationId} quote={quote} />
    </Panel>
  );
}

function Countdown({ quote }: { quote: Quote }) {
  const t = useTranslations("Lalamove");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (isExpired(quote, now)) {
    return (
      <Text style={[styles.label, styles.expired]}>{t("quoteExpired")}</Text>
    );
  }
  const seconds = Math.ceil((new Date(quote.expiresAt).getTime() - now) / 1000);
  return (
    <Text style={styles.label}>
      {t("summary.quoteValidCountdown")}{" "}
      <Text style={styles.time}>
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </Text>
    </Text>
  );
}

const styles = StyleSheet.create({
  top: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
  },
  trip: {
    alignItems: "flex-end",
  },
  label: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: "#4B5563",
  },
  total: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 30,
    color: Orange.main,
  },
  time: {
    fontFamily: DDin.bold,
    fontVariant: ["tabular-nums"],
    color: Orange.main,
  },
  expired: {
    fontFamily: DDin.semibold,
    color: "#DC2626",
  },
});
