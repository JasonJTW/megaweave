import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type KeyboardTypeOptions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import useSWR from "swr";
import { useFormatter, useTranslations } from "use-intl";

import { LoadError } from "@/components/chat/load-error";
import { AddressField } from "@/components/delivery/address-field";
import {
  ActionButton,
  Orange,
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
export function DeliveryQuote({
  postId,
  weaveId,
}: {
  postId: string;
  /** The Weave it was opened for; without it, the only approved one is taken. */
  weaveId?: number;
}) {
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
        <WeaveQuote post={post} weaveId={weaveId} />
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

/** Picks the Weave, and keeps what was entered before a pick from reaching it. */
function WeaveQuote({ post, weaveId }: { post: Post; weaveId?: number }) {
  const { data: weaves, error } = useSWR<{ weaves: Weave[] }>(
    `/api/weaves?postId=${post.id}&status=approved`,
  );
  const approved = weaves?.weaves ?? [];
  // The Weave this delivery is for: its two sides will see the addresses and phone numbers.
  // When the list first has any, the one this was opened for is taken, or else a single one,
  // which stays only while it is the only one; after that the user chooses (null: still to
  // choose), whatever happens to the list.
  // Every pick gets a new form, the automatic one too: what was entered before may be meant for
  // someone else.
  const [picked, setPicked] = useState<{
    id: number;
    byUser: boolean;
  } | null>();
  const [picks, setPicks] = useState(0);
  const pick = (id: number, byUser: boolean) => {
    setPicked({ id, byUser });
    setPicks(picks + 1);
  };
  if (picked === undefined && approved.length > 0) {
    const first = weaveId
      ? approved.find(({ id }) => id === weaveId)
      : approved.length === 1
        ? approved[0]
        : undefined;
    if (first) pick(first.id, !!weaveId);
    else setPicked(null);
  } else if (picked && !picked.byUser && approved.length > 1) {
    setPicked(null);
  }

  // The form waits for the answer, which may pick a Weave and so start the form anew.
  if (!weaves && !error) {
    return (
      <View style={styles.status}>
        <ActivityIndicator color={Brand.primary} />
      </View>
    );
  }
  return (
    <QuoteForm
      key={picks}
      post={post}
      weaves={weaves && approved}
      weave={approved.find(({ id }) => id === picked?.id)}
      onPickWeave={(id) => {
        if (id !== picked?.id) pick(id, true);
      }}
    />
  );
}

function QuoteForm({
  post,
  weaves,
  weave,
  onPickWeave,
}: {
  post: Post;
  /** The user's approved Weaves for the post; undefined when they could not be loaded. */
  weaves: Weave[] | undefined;
  /** The one the delivery is for; undefined while there is none or the user has to choose. */
  weave: Weave | undefined;
  onPickWeave: (id: number) => void;
}) {
  const t = useTranslations("Lalamove");
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const openWeave = useOpenWeave(post);
  const approved = weaves ?? [];

  // The item leaves from a Share's address and goes to a Wish's (ADR 0001). A Weave keeps its
  // Giver and Receiver when the post's type is edited later.
  const [toPost] = useState(
    weave ? weave.receiver_id === post.user_id : post.type === "wish",
  );
  const [pickup, setPickup] = useState<Stop>(() => ({
    ...EMPTY_STOP,
    place: toPost ? null : placeOf(post),
  }));
  const [dropoff, setDropoff] = useState<Stop>(() => ({
    ...EMPTY_STOP,
    place: toPost ? placeOf(post) : null,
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
  // The Weave that is being checked out. It stays the same whatever happens to the list; the
  // server checks that it is still approved.
  const [paying, setPaying] = useState<Weave>();
  const delivered = paying ?? weave;
  // A pick starts a new form, so there is none to fill in before it.
  const mustPickWeave = approved.length > 0 && !delivered;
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

  // Whoever left this form while it was checking out is not sent on to pay.
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      // Another Weave's form must not show this one's fares either.
      addresses.current += 1;
    };
  }, []);

  async function pay() {
    if (!quote || !weave) return;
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
    setPaying(weave);
    try {
      const { tradeNo, paymentPath } = await checkout({
        postId: post.id,
        weaveId: weave.id,
        quote,
        pickup,
        dropoff,
      });
      if (!isMounted.current) return;
      // A quotation pays for one order.
      setQuotes({});
      router.push(
        `/delivery/payment-result?MerchantTradeNo=${encodeURIComponent(tradeNo)}&pay=${encodeURIComponent(paymentPath)}`,
      );
    } catch (error) {
      toast(apiErrorMessage(error, t("order.orderFailed")), "error");
    } finally {
      setPaying(undefined);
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
      <SandboxNotice showCard={approved.length > 0} />
      {approved.length > (delivered ? 1 : 0) && (
        <WeavePicker
          weaves={approved}
          selected={delivered?.id}
          disabled={!!paying}
          onSelect={onPickWeave}
        />
      )}
      {mustPickWeave ? (
        <Text style={styles.label}>{t("order.weaveRequired")}</Text>
      ) : (
        <>
          <Panel title={post.title}>
            <AddressField
              label={t(
                toPost ? "order.pickupAddress" : "quotation.pickupOrigin",
              )}
              placeholder={t("order.pickupAddressPlaceholder")}
              place={pickup.place}
              onChange={(place) =>
                changePlace(() => setPickup((stop) => ({ ...stop, place })))
              }
            />
            <AddressField
              label={t("quotation.dropoffDestination")}
              placeholder={t("quotation.placeholderDestination")}
              place={dropoff.place}
              onChange={(place) =>
                changePlace(() => setDropoff((stop) => ({ ...stop, place })))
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
          ) : weaves && approved.length === 0 && !paying ? (
            <ActionButton
              icon="weaving"
              label={t("quotation.weaveThis")}
              busy={openWeave.opening}
              onPress={() => void openWeave.open("all")}
            />
          ) : null}
          {quote && delivered && (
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
                  busy={!!paying}
                  onPress={() => void pay()}
                />
              )}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

function WeavePicker({
  weaves,
  selected,
  disabled,
  onSelect,
}: {
  weaves: Weave[];
  selected: number | undefined;
  disabled: boolean;
  onSelect: (id: number) => void;
}) {
  const t = useTranslations("Lalamove.order");
  const format = useFormatter();
  return (
    <Panel title={t("weave")}>
      <View accessibilityRole="radiogroup" style={styles.field}>
        {weaves.map(({ id, giver_name, receiver_name, items, created_at }) => (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityState={{ checked: id === selected, disabled }}
            disabled={disabled}
            onPress={() => onSelect(id)}
            style={[styles.weave, id === selected && styles.selected]}
          >
            <Text style={styles.label}>
              {[
                `${giver_name} → ${receiver_name}`,
                ...(items ?? []).flatMap(({ title }) => title ?? []),
                format.dateTime(new Date(created_at), {
                  dateStyle: "short",
                  timeStyle: "short",
                }),
                `#${id}`,
              ].join(" · ")}
            </Text>
          </Pressable>
        ))}
      </View>
    </Panel>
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
  weave: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: "#E5E7EB",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  selected: {
    borderColor: Orange.button,
    backgroundColor: Orange.tint,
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
