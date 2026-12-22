import { router } from "expo-router";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type KeyboardTypeOptions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import useSWR from "swr";
import { useTranslations } from "use-intl";

import { LoadError } from "@/components/chat/load-error";
import { AddressField } from "@/components/delivery/address-field";
import {
  ActionButton,
  Panel,
  SandboxNotice,
} from "@/components/delivery/parts";
import {
  QuoteSummary,
  useIsExpired,
} from "@/components/delivery/quote-summary";
import { VehiclePicker } from "@/components/delivery/vehicle-picker";
import { TextField } from "@/components/fields/text-field";
import { useOpenWeave } from "@/components/item/use-open-weave";
import { PageHeader } from "@/components/page-header";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import {
  checkout,
  isExpired,
  placeOf,
  requestQuotes,
  toPhone,
  type Quotes,
  type Stop,
  type Vehicle,
} from "@/lib/delivery";
import { usePost, type Post } from "@/lib/post";
import type { Weave } from "@/lib/weave";

/**
 * Quotes a delivery for a post's item. Anyone may ask for the fare; the two sides of an
 * approved Weave can book it.
 */
export function DeliveryQuote({ postId }: { postId: string }) {
  const t = useTranslations("Lalamove");
  const tPost = useTranslations("PostDetail");
  const { post, error, refresh } = usePost(postId, { cached: true });
  return (
    <View style={styles.screen}>
      <PageHeader>
        <Text accessibilityRole="header" style={styles.heading}>
          {t("quotation.headerTitle")}
        </Text>
      </PageHeader>
      {post && post.org_id == null ? (
        <QuoteForm post={post} />
      ) : (
        <View style={styles.status}>
          {post ? (
            // Organisation items are pickup only.
            <Text style={styles.statusText}>{tPost("notFound")}</Text>
          ) : error ? (
            <LoadError error={error} onRetry={() => void refresh()} />
          ) : (
            <ActivityIndicator color={Brand.primary} />
          )}
        </View>
      )}
    </View>
  );
}

const EMPTY_STOP: Stop = {
  place: null,
  name: "",
  phone: "",
  floor: "",
  note: "",
};

function QuoteForm({ post }: { post: Post }) {
  const t = useTranslations("Lalamove");
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const openWeave = useOpenWeave(post);
  const { data: weaves } = useSWR<{ weaves: Weave[] }>(
    `/api/weaves?postId=${post.id}&status=approved`,
  );
  const weave = weaves?.weaves[0];

  // The item leaves from a Share's address and goes to a Wish's.
  const isWish = post.type === "wish";
  const [pickup, setPickup] = useState<Stop>(() => ({
    ...EMPTY_STOP,
    place: isWish ? null : placeOf(post),
  }));
  const [dropoff, setDropoff] = useState<Stop>(() => ({
    ...EMPTY_STOP,
    place: isWish ? placeOf(post) : null,
  }));
  const [filledFor, setFilledFor] = useState<number>();
  if (weave && filledFor !== weave.id) {
    setFilledFor(weave.id);
    setPickup({ ...pickup, name: pickup.name || weave.giver_name });
    setDropoff({ ...dropoff, name: dropoff.name || weave.receiver_name });
  }

  const [vehicle, setVehicle] = useState<Vehicle>("MOTORCYCLE");
  const [quotes, setQuotes] = useState<Quotes>({});
  const [quoting, setQuoting] = useState(false);
  const [paying, setPaying] = useState(false);
  // Tells an answer for addresses that were changed meanwhile.
  const addresses = useRef(0);
  const quote = quotes[vehicle];
  const expired = useIsExpired(quote);

  function changePlace(change: () => void) {
    addresses.current += 1;
    setQuotes({});
    setQuoting(false);
    change();
  }

  async function getQuotes() {
    if (!pickup.place || !dropoff.place) {
      toast(t("order.addressesRequired"), "error");
      return;
    }
    const asked = addresses.current;
    setQuoting(true);
    try {
      const answer = await requestQuotes(pickup.place, dropoff.place);
      if (asked === addresses.current) setQuotes(answer);
    } catch (error) {
      if (asked === addresses.current) {
        toast(apiErrorMessage(error, t("quotation.quoteFailed")), "error");
      }
    } finally {
      if (asked === addresses.current) setQuoting(false);
    }
  }

  async function pay() {
    if (!quote || !pickup.place || !dropoff.place) return;
    const missing = !pickup.name.trim()
      ? "senderNameRequired"
      : !toPhone(pickup.phone)
        ? "senderPhoneRequired"
        : !dropoff.name.trim()
          ? "recipientNameRequired"
          : !toPhone(dropoff.phone)
            ? "recipientPhoneRequired"
            : isExpired(quote)
              ? "quoteExpiredError"
              : null;
    if (missing) {
      toast(t(`order.${missing}`), "error");
      return;
    }
    setPaying(true);
    try {
      const { tradeNo, paymentPath } = await checkout({
        postId: post.id,
        vehicle,
        quote,
        pickup: { ...pickup, place: pickup.place },
        dropoff: { ...dropoff, place: dropoff.place },
      });
      // A quotation pays for one order.
      setQuotes({});
      router.push(
        `/delivery/payment-result?MerchantTradeNo=${encodeURIComponent(tradeNo)}&pay=${encodeURIComponent(paymentPath)}`,
      );
    } catch (error) {
      toast(apiErrorMessage(error, t("order.orderFailed")), "error");
    } finally {
      setPaying(false);
    }
  }

  return (
    <ScrollView
      testID="quote"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={[
        styles.content,
        { paddingBottom: insets.bottom + 24 },
      ]}
    >
      <SandboxNotice showCard={weave !== undefined} />
      <Panel title={post.title}>
        <AddressField
          label={t(isWish ? "order.pickupAddress" : "quotation.pickupOrigin")}
          placeholder={t("order.pickupAddressPlaceholder")}
          place={pickup.place}
          onChange={(place) =>
            changePlace(() => setPickup({ ...pickup, place }))
          }
        />
        <AddressField
          label={t("quotation.dropoffDestination")}
          placeholder={t("quotation.placeholderDestination")}
          place={dropoff.place}
          onChange={(place) =>
            changePlace(() => setDropoff({ ...dropoff, place }))
          }
        />
      </Panel>
      <Panel title={t("quotation.selectVehicle")}>
        <VehiclePicker
          selected={vehicle}
          quotes={quotes}
          onSelect={setVehicle}
        />
      </Panel>
      {quote && <QuoteSummary quote={quote} />}
      {!quote || expired ? (
        <ActionButton
          icon="refresh"
          label={
            quoting
              ? t("quotation.calculating")
              : quote
                ? t("quoteExpiredRecalculate")
                : t("quotation.calcButton")
          }
          busy={quoting}
          disabled={!pickup.place || !dropoff.place}
          onPress={() => void getQuotes()}
        />
      ) : weaves && !weave ? (
        <ActionButton
          icon="weaving"
          label={t("quotation.weaveThis")}
          busy={openWeave.opening}
          onPress={() => void openWeave.open("all")}
        />
      ) : null}
      {quote && weave && (
        <>
          <Contact
            title={t("order.senderSection")}
            fields="sender"
            stop={pickup}
            onChange={setPickup}
          />
          <Contact
            title={t("order.recipientSection")}
            fields="recipient"
            stop={dropoff}
            onChange={setDropoff}
          />
          {!expired && (
            <ActionButton
              kind="pay"
              label={
                paying
                  ? t("order.connectingPayment")
                  : t("order.paySecurely", {
                      total: quote.priceBreakdown.total,
                    })
              }
              busy={paying}
              onPress={() => void pay()}
            />
          )}
        </>
      )}
    </ScrollView>
  );
}

// The catalog's names of the same four fields, for each end.
const CONTACT_FIELDS = {
  sender: {
    name: "senderName",
    phone: "senderPhone",
    floor: "pickupFloorUnit",
    note: "pickupRemarks",
  },
  recipient: {
    name: "recipientName",
    phone: "recipientPhone",
    floor: "dropoffFloorUnit",
    note: "dropoffRemarks",
  },
} as const;

const LIMITS = { name: 100, phone: 20, floor: 50, note: 180 };
const KEYBOARD: Partial<Record<keyof typeof LIMITS, KeyboardTypeOptions>> = {
  phone: "phone-pad",
};

function Contact({
  title,
  fields,
  stop,
  onChange,
}: {
  title: string;
  fields: keyof typeof CONTACT_FIELDS;
  stop: Stop;
  onChange: (stop: Stop) => void;
}) {
  const t = useTranslations("Lalamove.order");
  return (
    <Panel title={title}>
      {(["name", "phone", "floor", "note"] as const).map((field) => {
        const key = CONTACT_FIELDS[fields][field];
        return (
          <View key={field} style={styles.field}>
            <Text style={styles.label}>{t(key)}</Text>
            <TextField
              accessibilityLabel={t(key)}
              placeholder={t(`${key}Placeholder`)}
              value={stop[field]}
              onChangeText={(text) => onChange({ ...stop, [field]: text })}
              keyboardType={KEYBOARD[field]}
              maxLength={LIMITS[field]}
            />
          </View>
        );
      })}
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
  status: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  statusText: {
    fontFamily: DDin.medium,
    fontSize: 18,
    color: Brand.gray700,
  },
  content: {
    gap: 16,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  field: {
    gap: 6,
  },
  label: {
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 14,
    color: Brand.gray700,
  },
});
