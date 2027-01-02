"use client";

import { useRouter } from "@/i18n/navigation";
import React, { useState, useRef, useCallback, useEffect } from "react";
import useSWR from "swr";
import { Post } from "@/app/types/schema";
import {
  Truck,
  MapPin,
  Navigation,
  RotateCw,
  ChevronDown,
  Sparkles,
  AlertCircle,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import toast from "react-hot-toast";
import OrderPlacementModal from "./OrderPlacementModal";
import QuotationSummaryCard from "./QuotationSummaryCard";
import VehicleIcon from "./VehicleIcon";
import { useUser } from "@/app/contexts/UserContext";
import { useAppDispatch } from "@/app/store/hooks";
import { openChat } from "@/app/store/chatPopupSlice";
import { ArrowRight } from "lucide-react";
import WeavingIcon from "@/app/components/icons/WeavingIcon";
import { findPendingWeaves, getLalamoveAction } from "@/utils/weaveGuard";
import { useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import {
  VEHICLE_TYPES,
  VEHICLE_SIZE_LIMITS,
  isVehicleType,
  type VehicleType,
  sanitizeTwAddress,
} from "@/utils/lalamove";
import { parseGooglePlace } from "@/utils/locationUtils";
import { signinUrlForCurrentPage } from "@/lib/returnTo";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { usePlaceAutocomplete } from "@/hooks/usePlaceAutocomplete";
import { api } from "@/lib/api";
import {
  deliveryEnds,
  goesToPost,
  inPostOrder,
  isPicked,
  isUnavailable,
  pickQuote,
  requestQuotes,
  type QuotationItem,
  type Quotes,
  type StopInput,
} from "@/lib/lalamoveQuotes";
import { openMirroredSource, type Weave } from "@/lib/weave";

export interface LalamoveQuotationProps {
  post: Post;
  /** The approved Weave the delivery is for, when the caller has it; otherwise it is looked up. */
  weave?: Weave;
}

/** Picks the Weave, and keeps what was entered before a pick from reaching it. */
export const LalamoveQuotation: React.FC<LalamoveQuotationProps> = ({
  post,
  weave: weaveProp,
}) => {
  const { user } = useUser();
  const searchParams = useSearchParams();
  // Auto-expand when returning from /signin with ?expand=1
  const [isExpanded, setIsExpanded] = useState(
    () => searchParams.get("expand") === "1",
  );

  // The user's approved Weaves for this post: only their two sides can book
  const { data: weavesData, error: weavesError } = useSWR<{ weaves: Weave[] }>(
    user && !weaveProp ? `/api/weaves?postId=${post.id}&status=approved` : null,
  );
  // The form waits for the answer, which may pick a Weave and so start the form anew
  const isLoadingWeaves = Boolean(
    user && !weaveProp && !weavesData && !weavesError,
  );
  const weaves = weaveProp
    ? [weaveProp]
    : findPendingWeaves(weavesData?.weaves, post.id);
  // The Weave this delivery is for: its two sides will see the addresses and phone numbers.
  // When the list first has any, the one this was opened for is taken, or else a single one,
  // which stays only while it is the only one; after that the user chooses (null: still to
  // choose), whatever happens to the list.
  // Every pick gets a new form, the automatic one too: what was entered before may be meant for
  // someone else.
  // The app's chat card opens this page for its own Weave
  const openedFor = weaveProp?.id ?? Number(searchParams.get("weaveId"));
  const [picked, setPicked] = useState<{
    id: number;
    byUser: boolean;
  } | null>();
  const [picks, setPicks] = useState(0);
  const pick = (id: number, byUser: boolean) => {
    setPicked({ id, byUser });
    setPicks(picks + 1);
  };
  if (picked === undefined && weaves.length > 0) {
    const first = openedFor
      ? weaves.find(({ id }) => id === openedFor)
      : weaves.length === 1
        ? weaves[0]
        : undefined;
    if (first) pick(first.id, !!openedFor);
    else setPicked(null);
  } else if (picked && !picked.byUser && weaves.length > 1) {
    setPicked(null);
  }

  return (
    <QuotationPanel
      key={picks}
      post={post}
      weaves={weaves}
      weave={weaves.find(({ id }) => id === picked?.id)}
      onPickWeave={(id) => pick(id, true)}
      isLoadingWeaves={isLoadingWeaves}
      isExpanded={isExpanded}
      setIsExpanded={setIsExpanded}
    />
  );
};

interface QuotationPanelProps {
  post: Post;
  weaves: Weave[];
  /** The one the delivery is for; undefined while there is none or the user has to choose. */
  weave: Weave | undefined;
  onPickWeave: (id: number) => void;
  isLoadingWeaves: boolean;
  isExpanded: boolean;
  setIsExpanded: (isExpanded: boolean) => void;
}

const QuotationPanel: React.FC<QuotationPanelProps> = ({
  post,
  weaves,
  weave,
  onPickWeave,
  isLoadingWeaves,
  isExpanded,
  setIsExpanded,
}) => {
  const t = useTranslations("Lalamove");
  const format = useFormatter();
  const apiErrorMessage = useApiErrorMessage();
  const router = useRouter();

  const [otherStop, setOtherStop] = useState<StopInput>({ address: "" });

  // Selected Service
  const [selectedService, setSelectedService] = useState<string>("MOTORCYCLE");

  // Quotation states
  const [loading, setLoading] = useState(false);
  const [quotations, setQuotations] = useState<Quotes>({});
  const [activeQuotation, setActiveQuotation] = useState<QuotationItem | null>(
    null,
  );
  const [isQuoteExpired, setIsQuoteExpired] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const { user } = useUser();
  const dispatch = useAppDispatch();
  // The Weave of the open order form. It stays the same whatever happens to the list; the
  // server checks at checkout that it is still approved.
  const [booking, setBooking] = useState<Weave>();
  const delivered = booking ?? weave;
  // A pick starts a new form, so there is none to fill in before it
  const mustPickWeave = weaves.length > 0 && !delivered;
  // The user enters the end that is not the post's
  const toPost = goesToPost(post, delivered);
  // The newest quote request; an answer to an older one is for other addresses
  const quoteRequestRef = useRef(0);
  // Another Weave's form must not show this one's answer
  useEffect(
    () => () => {
      quoteRequestRef.current++;
    },
    [],
  );

  // The newest entered address; a location found for an older one comes too late
  const otherStopEditRef = useRef(0);

  // A quote is only for the addresses it was made for, so changing one drops it
  const dropQuotes = () => {
    quoteRequestRef.current++;
    setQuotations({});
    setActiveQuotation(null);
    setIsQuoteExpired(false);
    setLoading(false);
    setErrorMsg(null);
  };
  const changeOtherStop = (next: StopInput) => {
    otherStopEditRef.current++;
    setOtherStop(next);
    dropQuotes();
  };
  const changePostStop = (next: StopInput) => {
    setCustomPostStop(next);
    dropQuotes();
  };

  const handleWeaveThisClick = async () => {
    //* Mirrored Posts take no Weaves: the exchange happens on the Source Post (ADR 0015)
    if (openMirroredSource(post)) return;
    if (!user) {
      toast.error(t("quotation.signInToMessage"));
      router.push(signinUrlForCurrentPage());
      return;
    }

    if (user.userId === (post.author_user_id ?? post.user_id)) {
      toast.error(t("quotation.cannotMessageSelf"));
      return;
    }

    try {
      const data = await api<{ conversationId: number }>(
        "/api/messages/start",
        {
          method: "POST",
          body: { recipient_public_id: post.author_public_id },
        },
      );

      dispatch(
        openChat({
          conversationId: data.conversationId,
          otherUser: {
            public_id: post.author_public_id,
            username: post.username,
            avatar_url: post.avatar_url,
          },
          post,
          item: { id: "all", title: "All" },
        }),
      );
    } catch (error) {
      console.error("Message error:", error);
      toast.error(
        apiErrorMessage(
          error,
          t("quotation.messageFailed", { username: post.username }),
        ),
      );
    }
  };

  // The post's own end (the order form can change it)
  const [customPostStop, setCustomPostStop] = useState<StopInput | null>(null);
  const postAddress =
    post.full_address ||
    post.location_name ||
    post.city ||
    (post.province
      ? `${post.province} ${post.city || ""}`
      : t("quotation.fallbackOrigin"));

  const postPlace: StopInput = {
    address: postAddress,
    lat: post.lat,
    lng: post.lng,
  };
  // A post without a place on the map: the user picks that end too
  const needsPostStop = !isPicked(postPlace);

  const { pickup, dropoff, senderName, recipientName } = deliveryEnds(
    toPost,
    delivered,
    customPostStop ?? postPlace,
    otherStop,
  );

  const otherInputRef = usePlaceAutocomplete(changeOtherStop);
  const postInputRef = usePlaceAutocomplete(changePostStop);

  // Request quotation function
  const handleFetchQuotation = async (targetServiceToSelect?: string) => {
    if (!otherStop.address.trim()) {
      setErrorMsg(
        t(toPost ? "order.addressesRequired" : "quotation.inputAddressError"),
      );
      return;
    }
    if (!isPicked(pickup) || !isPicked(dropoff)) {
      setErrorMsg(t("quotation.pickPlaceError"));
      return;
    }

    const request = ++quoteRequestRef.current;
    const isCurrent = () => request === quoteRequestRef.current;
    setLoading(true);
    setErrorMsg(null);
    setIsQuoteExpired(false);

    try {
      const quotes = await requestQuotes(pickup, dropoff);
      if (!isCurrent()) return;
      setQuotations(quotes);

      const picked = targetServiceToSelect || selectedService;
      const current = pickQuote(quotes, picked);
      if (current) {
        setActiveQuotation(current);
        // The picked vehicle may not have been quoted
        setSelectedService(current.serviceType);
        if (isUnavailable(quotes, picked)) {
          toast.error(
            t("quotation.vehicleReplaced", {
              vehicle: t(`vehicles.${picked as VehicleType}.name`),
              other: t(`vehicles.${current.serviceType as VehicleType}.name`),
            }),
          );
        } else {
          toast.success(t("quotation.quoteUpdated"));
        }
      }
    } catch (err: unknown) {
      if (!isCurrent()) return;
      console.error("Fetch quotation error:", err);
      const message = apiErrorMessage(err, t("quotation.quoteFailed"));
      setErrorMsg(message);
      toast.error(message);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  // Expired callback from QuoteCountdown
  const handleExpireChange = useCallback((expired: boolean) => {
    setIsQuoteExpired(expired);
  }, []);

  // Update active quote when user switches service type
  const handleSelectService = (serviceId: string) => {
    setSelectedService(serviceId);
    const existing = quotations[serviceId];

    if (existing) {
      setActiveQuotation(existing);
    } else if (otherStop.address) {
      // 點擊任何車型按鈕皆批量請求所有車型報價，確保所有按鈕同時顯示金額
      handleFetchQuotation(serviceId);
    }
  };

  // Use current GPS location
  const handleGetCurrentLocation = () => {
    if (!navigator.geolocation) {
      toast.error(t("quotation.geolocationUnsupported"));
      return;
    }

    setIsLocating(true);
    const edit = otherStopEditRef.current;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        const arriveAt = (address: string) => {
          // The user has entered another address, or is booking, meanwhile
          if (edit !== otherStopEditRef.current) return;
          changeOtherStop({ address, lat: latitude, lng: longitude });
        };

        const fallbackLabel = t("quotation.gpsFallback", {
          lat: latitude.toFixed(4),
          lng: longitude.toFixed(4),
        });

        // Try reverse geocoding — gracefully skip if Geocoding API is not enabled
        if (window.google?.maps?.Geocoder) {
          try {
            const geocoder = new window.google.maps.Geocoder();
            geocoder.geocode(
              { location: { lat: latitude, lng: longitude } },
              (results, status) => {
                setIsLocating(false);
                if (status === "OK" && results?.[0]) {
                  const parsed = parseGooglePlace(
                    results[0] as unknown as google.maps.places.PlaceResult,
                  );
                  arriveAt(
                    sanitizeTwAddress(
                      parsed.full_address || results[0].formatted_address,
                    ),
                  );
                } else {
                  // Geocoding API disabled or no results — use coordinates directly
                  arriveAt(fallbackLabel);
                }
              },
            );
          } catch {
            // Geocoding API not available or threw synchronously
            setIsLocating(false);
            arriveAt(fallbackLabel);
          }
        } else {
          setIsLocating(false);
          arriveAt(fallbackLabel);
        }
      },
      (err) => {
        setIsLocating(false);
        console.warn("Geolocation error:", err);
        toast.error(t("quotation.geolocationFailed"));
      },
      { timeout: 10000, enableHighAccuracy: true },
    );
  };

  const lalamoveAction = getLalamoveAction({
    isQuoteExpired,
    hasPendingWeave: weaves.length > 0,
  });

  const pickupLabel = t(
    toPost ? "quotation.pickupAddress" : "quotation.pickupOrigin",
  );
  const pickupPlaceholder = t("order.pickupAddressPlaceholder");
  const dropoffLabel = t("quotation.dropoffDestination");
  const dropoffPlaceholder = t("quotation.placeholderDestination");
  const [postLabel, otherLabel] = inPostOrder(toPost, [
    pickupLabel,
    dropoffLabel,
  ]);
  const [postPlaceholder, otherPlaceholder] = inPostOrder(toPost, [
    pickupPlaceholder,
    dropoffPlaceholder,
  ]);

  const postField = (
    <>
      <span className="text-[11px] font-semibold">{postLabel}</span>
      {needsPostStop ? (
        <input
          ref={postInputRef}
          type="text"
          aria-label={postLabel}
          value={customPostStop?.address ?? ""}
          onChange={(e) => changePostStop({ address: e.target.value })}
          placeholder={postPlaceholder}
          className="w-full rounded-lg border border-gray-200 bg-gray-50/50 px-3 py-2 text-xs text-gray-800 placeholder-gray-400 transition-all focus:border-orange-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-orange-500"
        />
      ) : (
        <p
          className="truncate text-xs font-medium text-gray-800"
          title={(customPostStop ?? postPlace).address}
        >
          {(customPostStop ?? postPlace).address}
        </p>
      )}
    </>
  );
  const otherField = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold">{otherLabel}</span>
        <button
          type="button"
          onClick={handleGetCurrentLocation}
          disabled={isLocating}
          className="flex items-center gap-1 text-[11px] font-medium text-orange-600 hover:text-orange-700 disabled:opacity-50"
        >
          <Navigation className="h-3 w-3" />
          {isLocating
            ? t("quotation.locating")
            : t("quotation.useCurrentLocation")}
        </button>
      </div>
      <input
        ref={otherInputRef}
        type="text"
        aria-label={otherLabel}
        value={otherStop.address}
        onChange={(e) => changeOtherStop({ address: e.target.value })}
        placeholder={otherPlaceholder}
        className="w-full rounded-lg border border-gray-200 bg-gray-50/50 px-3 py-2 text-xs text-gray-800 placeholder-gray-400 transition-all focus:border-orange-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-orange-500"
      />
    </>
  );
  const [pickupField, dropoffField] = inPostOrder(toPost, [
    postField,
    otherField,
  ]);

  return (
    <div className="my-5 overflow-hidden rounded-2xl border border-orange-200/70 bg-gradient-to-br from-orange-50/40 via-white to-amber-50/30 p-4 shadow-sm transition-all sm:p-5">
      {/* Header Bar */}
      <div className="flex items-start justify-between gap-3 sm:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-500 text-white shadow-sm shadow-orange-500/20">
            <Truck className="h-5 w-5 shrink-0" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h3 className="font-ddin text-[16px] font-bold leading-tight text-gray-900 sm:text-[17px]">
                {t("quotation.headerTitle")}
              </h3>
              <span className="shrink-0 whitespace-nowrap rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-700 sm:text-[11px]">
                {t("quotation.headerBadge")}
              </span>
            </div>
            <p className="mt-0.5 line-clamp-2 text-[11px] text-gray-500 sm:line-clamp-1 sm:text-[12px]">
              {t("quotation.headerSubtitle")}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            // 嘗試展開時先確認已登入；未登入則導向登入頁並帶 returnTo + expand=1
            if (!isExpanded && !user) {
              const currentPath =
                typeof window !== "undefined"
                  ? window.location.pathname + window.location.search
                  : "/";
              // 在 returnTo 的 URL 裡附加 ?expand=1，登入後自動展開
              const separator = currentPath.includes("?") ? "&" : "?";
              const returnTo = encodeURIComponent(
                `${currentPath}${separator}expand=1`,
              );
              toast(t("quotation.signInForQuote"), { icon: "🔑" });
              router.push(`/signin?returnTo=${returnTo}`);
              return;
            }
            setIsExpanded(!isExpanded);
          }}
          className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-orange-600 transition-colors hover:bg-orange-100/60 sm:text-[13px]"
        >
          <span>
            {isExpanded ? t("quotation.collapse") : t("quotation.expand")}
          </span>
          <motion.div
            animate={{ rotate: isExpanded ? 180 : 0 }}
            transition={{ duration: 0.25, ease: "easeInOut" }}
            className="flex items-center justify-center"
          >
            <ChevronDown className="h-4 w-4 shrink-0" />
          </motion.div>
        </button>
      </div>

      {/* Quick summary preview if collapsed */}
      <AnimatePresence>
        {!isExpanded && activeQuotation && !mustPickWeave && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginTop: 0 }}
            animate={{ opacity: 1, height: "auto", marginTop: 12 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            transition={{ duration: 0.25, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="shadow-xs flex items-center justify-between gap-2 rounded-xl border border-orange-100 bg-white/80 px-3.5 py-2.5 text-sm">
              <div className="flex min-w-0 flex-1 items-center gap-2 text-gray-600">
                <span className="truncate font-medium text-gray-800">
                  {isVehicleType(activeQuotation.serviceType)
                    ? t(`vehicles.${activeQuotation.serviceType}.name`)
                    : activeQuotation.serviceType}
                </span>
                <span className="shrink-0">•</span>
                <span className="shrink-0 whitespace-nowrap">
                  {t("quotation.approxDistance", {
                    km: (
                      Number(activeQuotation.distance?.value || 0) / 1000
                    ).toFixed(1),
                  })}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="whitespace-nowrap font-bold text-orange-600">
                  NT$ {activeQuotation.priceBreakdown?.total || 0}
                </span>
                <button
                  onClick={() => setIsExpanded(true)}
                  className="shrink-0 whitespace-nowrap text-xs text-orange-600 underline underline-offset-2"
                >
                  {t("quotation.change")}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Expanded Content */}
      <AnimatePresence initial={false}>
        {isExpanded && !isLoadingWeaves && (
          <motion.div
            key="lalamove-expanded-content"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="mt-4 space-y-4 border-t border-orange-100/80 pt-3">
              {weaves.length > (weave ? 1 : 0) && (
                <label className="block text-xs font-semibold text-gray-700">
                  {t("order.weave")}
                  <select
                    value={weave?.id ?? ""}
                    onChange={(e) => onPickWeave(Number(e.target.value))}
                    className="mt-1.5 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-normal text-gray-800 focus:border-orange-500 focus:outline-none"
                  >
                    <option value="" disabled>
                      {t("order.weavePlaceholder")}
                    </option>
                    {weaves.map(
                      ({
                        id,
                        giver_name,
                        receiver_name,
                        items,
                        created_at,
                      }) => (
                        <option key={id} value={id}>
                          {[
                            `${giver_name} → ${receiver_name}`,
                            ...(items ?? []).flatMap(
                              ({ title }) => title ?? [],
                            ),
                            format.dateTime(new Date(created_at), {
                              dateStyle: "short",
                              timeStyle: "short",
                            }),
                            `#${id}`,
                          ].join(" · ")}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              )}

              {mustPickWeave ? (
                <p className="text-xs text-gray-600">
                  {t("order.weaveRequired")}
                </p>
              ) : (
                <>
                  {/* 1. Origin & Destination Inputs */}
                  <div className="shadow-xs space-y-2.5 rounded-xl border border-gray-100 bg-white/90 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <div className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                        <MapPin className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1 text-emerald-700">
                        {pickupField}
                      </div>
                    </div>

                    <div className="ml-2.5 h-3 border-l-2 border-dashed border-gray-200"></div>

                    <div className="flex items-start gap-2.5">
                      <div className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-orange-100 text-orange-600">
                        <Navigation className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1 text-orange-700">
                        {dropoffField}
                      </div>
                    </div>
                  </div>

                  {/* 2. Vehicle Selector */}
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-gray-700">
                      {t("quotation.selectVehicle")}
                    </label>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {VEHICLE_TYPES.map((id) => {
                        const isSelected = selectedService === id;
                        const quote = quotations[id];

                        return (
                          <button
                            key={id}
                            type="button"
                            // The answer on its way selects a vehicle too
                            disabled={loading || isUnavailable(quotations, id)}
                            onClick={() => handleSelectService(id)}
                            className={`relative flex flex-col items-center justify-center rounded-xl p-2.5 text-center transition-all disabled:opacity-50 ${
                              isSelected
                                ? "shadow-xs border-2 border-orange-500 bg-orange-50/80 ring-1 ring-orange-400/20"
                                : "border border-gray-200 bg-white hover:border-orange-200 hover:bg-orange-50/30"
                            }`}
                          >
                            <div
                              className={`mb-1 flex h-7 w-7 items-center justify-center rounded-full ${
                                isSelected
                                  ? "bg-orange-500 text-white"
                                  : "bg-gray-100 text-gray-600"
                              }`}
                            >
                              <VehicleIcon vehicle={id} />
                            </div>
                            <span className="text-xs font-bold text-gray-800">
                              {t(`vehicles.${id}.name`)}
                            </span>
                            <span className="text-[10px] text-gray-500">
                              {t(`vehicles.${id}.weightLimit`)}
                            </span>
                            <span className="text-[9px] text-gray-400">
                              {VEHICLE_SIZE_LIMITS[id]}
                            </span>

                            {quote && (
                              <span className="mt-1 font-ddin text-[13px] font-extrabold text-orange-600">
                                NT$ {quote.priceBreakdown?.total || 0}
                              </span>
                            )}
                            {isUnavailable(quotations, id) && (
                              <span className="mt-1 text-[10px] text-gray-500">
                                {t("quotation.vehicleUnavailable")}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {/* Capacity Guide for Selected Vehicle */}
                    {isVehicleType(selectedService) && (
                      <div className="mt-2 flex items-center justify-between rounded-lg border border-orange-100/60 bg-orange-50/60 px-2.5 py-1.5 text-[11px] text-orange-800">
                        <span className="font-medium">
                          {t("quotation.capacityLimit", {
                            vehicle: t(`vehicles.${selectedService}.name`),
                            size: VEHICLE_SIZE_LIMITS[selectedService],
                            weight: t(
                              `vehicles.${selectedService}.weightLimit`,
                            ),
                          })}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Action Button if quotation not yet fetched */}
                  {(!activeQuotation || errorMsg) && (
                    <button
                      type="button"
                      onClick={() => handleFetchQuotation()}
                      disabled={loading || !otherStop.address.trim()}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 py-2.5 font-ddin text-sm font-bold text-white shadow-sm shadow-orange-500/20 transition-all hover:bg-orange-600 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {loading ? (
                        <>
                          <RotateCw className="h-4 w-4 animate-spin" />
                          {t("quotation.calculating")}
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-4 w-4" />
                          {t("quotation.calcButton")}
                        </>
                      )}
                    </button>
                  )}

                  {errorMsg && (
                    <div className="flex items-center gap-2 rounded-lg bg-red-50 p-2.5 text-xs text-red-600">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  {/* 3. Quotation Result Card (Shared Component) */}
                  {/* No exit animation: a dropped quote must not stay bookable while it fades */}
                  {activeQuotation && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                      className="overflow-hidden"
                    >
                      <QuotationSummaryCard
                        quotation={activeQuotation}
                        onExpireChange={handleExpireChange}
                        // A vehicle may have failed only this time
                        showSmallRecalculateButton={
                          lalamoveAction !== "recalculate"
                        }
                        onRecalculate={() => handleFetchQuotation()}
                        isRecalculating={loading}
                        actionButton={
                          lalamoveAction === "recalculate" ? (
                            <button
                              type="button"
                              onClick={() => handleFetchQuotation()}
                              disabled={loading}
                              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 py-3 font-ddin text-sm font-bold text-white shadow-md shadow-orange-500/20 transition-all hover:from-amber-600 hover:to-orange-600 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <RotateCw
                                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
                              />
                              <span>
                                {loading
                                  ? t("quotation.calculating")
                                  : t("quoteExpiredRecalculate")}
                              </span>
                            </button>
                          ) : lalamoveAction === "weave_this" ? (
                            <button
                              type="button"
                              onClick={handleWeaveThisClick}
                              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary py-3 font-ddin text-sm font-semibold tracking-wider text-white shadow-md shadow-primary/20 transition-all hover:bg-primary/90 active:scale-[0.99]"
                            >
                              <WeavingIcon className="!h-[19px] !w-[19px] text-white" />
                              <span>{t("quotation.weaveThis")}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                // A location found from now on comes too late
                                otherStopEditRef.current++;
                                setBooking(weave);
                              }}
                              className="flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 py-3 font-ddin text-sm font-bold text-white shadow-md shadow-orange-500/25 transition-all hover:bg-orange-600 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Truck className="h-4 w-4" />
                              <span>
                                {t("quotation.bookLalamove", {
                                  total:
                                    activeQuotation.priceBreakdown?.total || 0,
                                })}
                              </span>
                              <ArrowRight className="h-4 w-4" />
                            </button>
                          )
                        }
                      />
                    </motion.div>
                  )}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Order Placement Modal */}
      {delivered && (
        <OrderPlacementModal
          weaveId={delivered.id}
          isOpen={!!booking}
          onClose={() => setBooking(undefined)}
          quotation={activeQuotation}
          allQuotations={quotations}
          onQuotationsUpdate={(quotes, active, pickup, dropoff) => {
            const [postStop, other] = inPostOrder(toPost, [pickup, dropoff]);
            changePostStop(postStop);
            changeOtherStop(other);
            setQuotations(quotes);
            setActiveQuotation(active);
            setSelectedService(active.serviceType);
          }}
          post={post}
          pickup={pickup}
          dropoff={dropoff}
          senderName={senderName}
          recipientName={recipientName}
          currentUser={user}
        />
      )}
    </div>
  );
};
export const LalamoveQuotationMemo = React.memo(LalamoveQuotation);
export default LalamoveQuotationMemo;
