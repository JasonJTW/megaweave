import { useEffect } from "react";
import useSWR from "swr";

import { apiDelete, ApiError, apiPost } from "@/lib/api";
import type { Place } from "@/lib/places";
import { locationText, type Post } from "@/lib/post";
import { useSocket } from "@/lib/socket";

// Lalamove deliveries paid through ECPay, ported from the web's utils/lalamove.ts,
// utils/deliveryStatus.ts and the pages under app/[locale]/delivery.

/** Names and limits are in the `Lalamove.vehicles` catalog, by this id. */
export const VEHICLES = [
  "MOTORCYCLE",
  "SUV",
  "VAN",
  "TRUCK175",
  "TRUCK330",
] as const;
export type Vehicle = (typeof VEHICLES)[number];
export const VEHICLE_SIZES: Record<Vehicle, string> = {
  MOTORCYCLE: "40×40×40 cm",
  SUV: "100×100×100 cm",
  VAN: "150×100×100 cm",
  TRUCK175: "200×120×120 cm",
  TRUCK330: "300×150×150 cm",
};
export const VEHICLE_EMOJI: Record<string, string> = {
  MOTORCYCLE: "🛵",
  MOTORCYCLE_LARGELALABAG: "🛵",
  MOTORCYCLE_INTERCITY: "🏍️",
  SUV: "🚙",
  VAN: "🚐",
  TRUCK175: "🚚",
  TRUCK330: "🚛",
  TRUCK500: "🚛",
};

type Fare = {
  total: string;
  base?: string;
  extraMileage?: string;
  surcharge?: string;
};

export type Quote = {
  quotationId: string;
  serviceType: string;
  expiresAt: string;
  priceBreakdown: Fare;
  distance?: { value: string };
  durationMins?: number;
};
export type Quotes = Partial<Record<Vehicle, Quote>>;

export const isExpired = (quote: Quote, now = Date.now()) =>
  new Date(quote.expiresAt).getTime() <= now;

/** A Google address as Lalamove takes it: no floor, one house-number mark. */
export function sanitizeAddress(address: string): string {
  return address
    .replace(
      /[\s,，]*[Bb]?\d*[Bb]?[Ff1lL]?[\s]*(?:樓|F|f|FL|fl)(?:之\d+)?/g,
      "",
    )
    .replace(/(號)\s*號/g, "$1")
    .replace(/[,，\s]+$/g, "")
    .trim();
}

/** The fare of every vehicle. Each is a paid Lalamove request. */
export async function requestQuotes(
  pickup: Place,
  dropoff: Place,
): Promise<Quotes> {
  const stop = (place: Place) => ({
    coordinates: { lat: place.lat.toFixed(6), lng: place.lng.toFixed(6) },
    address: sanitizeAddress(place.fullAddress),
  });
  const { quotations } = await apiPost<{ quotations: Quote[] }>(
    "/api/lalamove/quotation",
    {
      serviceTypes: VEHICLES,
      stops: [stop(pickup), stop(dropoff)],
      // For the driver, whatever language the app is in.
      language: "zh_TW",
    },
  );
  const quotes: Quotes = {};
  for (const quote of quotations) {
    if (VEHICLES.includes(quote.serviceType as Vehicle)) {
      quotes[quote.serviceType as Vehicle] = quote;
    }
  }
  // Lalamove offers one of the two trucks, depending on the city.
  const { TRUCK175: small, TRUCK330: big } = quotes;
  if (big && !small) quotes.TRUCK175 = { ...big, serviceType: "TRUCK175" };
  if (small && !big) quotes.TRUCK330 = { ...small, serviceType: "TRUCK330" };
  return quotes;
}

/** Where the post's item is (or, on a Wish, where it is wanted), when the post says so. */
export function placeOf(post: Post): Place | null {
  if (!post.lat || !post.lng) return null;
  return {
    placeId: post.place_id ?? undefined,
    name: post.location_name ?? undefined,
    url: post.location_url ?? undefined,
    fullAddress: post.full_address || locationText(post),
    province: post.province ?? undefined,
    city: post.city ?? undefined,
    route: post.route ?? undefined,
    zipCode: post.zip_code ?? undefined,
    lat: Number(post.lat),
    lng: Number(post.lng),
  };
}

/** One end of a delivery. */
export type Stop = {
  place: Place | null;
  name: string;
  phone: string;
  floor: string;
  note: string;
};

/** "0912-345-678" → "+886912345678"; null for what is no phone number in Taiwan. */
export function toPhone(text: string): string | null {
  const digits = text.replace(/[\s()-]/g, "").replace(/^\+?886/, "");
  const number = digits.replace(/^0/, "");
  return /^[2-9]\d{7,8}$/.test(number) ? `+886${number}` : null;
}

function remarks({ floor, note }: Stop): string | undefined {
  const parts = [floor.trim() && `樓層門牌：${floor.trim()}`, note.trim()];
  return parts.filter(Boolean).join("，") || undefined;
}

type ReadyStop = Stop & { place: Place };

/**
 * Creates the order. `paymentPath` is the page, on the API's host, where it is paid; the
 * order goes to Lalamove once ECPay reports the payment. Rejects with ApiError.
 */
export async function checkout(order: {
  postId: number;
  vehicle: Vehicle;
  quote: Quote;
  pickup: ReadyStop;
  dropoff: ReadyStop;
}): Promise<{ tradeNo: string; paymentPath: string }> {
  const { quote, pickup, dropoff } = order;
  const address = (place: Place) => ({
    ...place,
    fullAddress: sanitizeAddress(place.fullAddress),
  });
  const { session, paymentPagePath } = await apiPost<{
    session: { formData: { MerchantTradeNo: string } };
    paymentPagePath?: string;
  }>("/api/payments/checkout", {
    channel: "app",
    postId: order.postId,
    serviceType: order.vehicle,
    quotationId: quote.quotationId,
    feeTotal: Number(quote.priceBreakdown.total),
    expiresAt: quote.expiresAt,
    pickup: address(pickup.place),
    pickupRemarks: remarks(pickup),
    dropoff: address(dropoff.place),
    dropoffRemarks: remarks(dropoff),
    senderName: pickup.name.trim(),
    senderPhone: toPhone(pickup.phone),
    recipientName: dropoff.name.trim(),
    recipientPhone: toPhone(dropoff.phone),
  });
  if (!paymentPagePath) throw new ApiError(500, undefined);
  return {
    tradeNo: session.formData.MerchantTradeNo,
    paymentPath: paymentPagePath,
  };
}

/** What the server makes of the payment and the order together. */
export type PaymentOutcome =
  | "AWAITING_PAYMENT"
  | "PAYMENT_FAILED"
  | "PLACING"
  | "DISPATCHED"
  | "REFUNDING"
  | "REFUNDED";
export type PaymentStatus = {
  outcome: PaymentOutcome;
  amount: number;
  lalamoveOrderId: string | null;
};

export const isPending = (outcome: PaymentOutcome) =>
  outcome === "AWAITING_PAYMENT" || outcome === "PLACING";

const PAYMENT_POLL_MS = 2_000;

/** A payment, asked for again until it is settled. */
export function usePaymentStatus(tradeNo: string | undefined) {
  const { data, error, mutate } = useSWR<PaymentStatus>(
    tradeNo ? `/api/payments/status/${encodeURIComponent(tradeNo)}` : null,
    {
      refreshInterval: (latest) =>
        latest && !isPending(latest.outcome) ? 0 : PAYMENT_POLL_MS,
      // Two seconds is also SWR's default, which would skip every other request.
      dedupingInterval: 500,
    },
  );
  return {
    payment: data,
    error: data ? undefined : (error as unknown),
    refresh: () => mutate(),
  };
}

type OrderStop = {
  address: string;
  name?: string | null;
  phone?: string | null;
};
type Driver = { name: string; phone: string; plateNumber: string };
/** GET /api/lalamove/orders/:id. */
export type DeliveryOrder = {
  orderId: string;
  status: string;
  serviceType?: string | null;
  shareLink?: string | null;
  driver?: Driver | null;
  priceBreakdown: Fare;
  stops: OrderStop[];
};
type OrderResponse = { order: DeliveryOrder };

export type DeliveryStage =
  | "assigning"
  | "toPickup"
  | "inTransit"
  | "delivered"
  | "cancelled"
  | "expired"
  | "rejected";

// Lalamove names one stage differently in its API versions and webhooks.
const STAGES: Record<string, DeliveryStage> = {
  ASSIGNING_DRIVER: "assigning",
  ASSIGNED: "toPickup",
  ON_GOING: "toPickup",
  PICKED_UP: "inTransit",
  IN_DELIVERY: "inTransit",
  COMPLETED: "delivered",
  FULFILLED: "delivered",
  DELIVERED: "delivered",
  FINISHED: "delivered",
  CANCELED: "cancelled",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
  REJECTED: "rejected",
  // What the server stores for a rejected order.
  FAILED: "rejected",
};
const STEPS: DeliveryStage[] = [
  "assigning",
  "toPickup",
  "inTransit",
  "delivered",
];

/** An unknown status shows as finding a driver, but can't be cancelled. */
export function deliveryView(status: string) {
  const known = STAGES[status.trim().toUpperCase()];
  const stage = known ?? "assigning";
  return {
    stage,
    /** 1 to 4, or 0 when it ended without a delivery. */
    step: STEPS.indexOf(stage) + 1,
    isCancellable: known === "assigning" || known === "toPickup",
    isFinal: stage === "delivered" || !STEPS.includes(stage),
  };
}

const ORDER_POLL_MS = 10_000;

/** An order, live over the socket; polling covers what it misses. */
export function useDeliveryOrder(orderId: string) {
  const socket = useSocket();
  const key = `/api/lalamove/orders/${encodeURIComponent(orderId)}`;
  const { data, error, mutate } = useSWR<OrderResponse>(key, {
    refreshInterval: (latest) =>
      latest && deliveryView(latest.order.status).isFinal ? 0 : ORDER_POLL_MS,
    // Asking again does not help with an order that is not there or not theirs.
    shouldRetryOnError: (failure) =>
      !(failure instanceof ApiError && failure.status < 500),
  });

  useEffect(() => {
    if (!socket) return;
    const join = () => socket.emit("join_delivery", orderId);
    const onUpdate = (update: {
      orderId?: string;
      status?: string;
      driver?: Partial<Driver> | null;
    }) => {
      if (update.orderId && update.orderId !== orderId) return;
      // A position alone changes nothing shown here.
      if (!update.status && !update.driver?.name) return;
      void mutate();
    };
    join();
    // A new connection is in no room.
    socket.on("connect", join);
    socket.on("delivery_update", onUpdate);
    return () => {
      socket.emit("leave_delivery", orderId);
      socket.off("connect", join);
      socket.off("delivery_update", onUpdate);
    };
  }, [socket, orderId, mutate]);

  return {
    order: data?.order,
    error: data ? undefined : (error as unknown),
    refresh: () => mutate(),
    /** Rejects with ApiError; what the order has become is fetched either way. */
    cancel: async () => {
      try {
        await apiDelete(key);
      } finally {
        await mutate();
      }
    },
  };
}
