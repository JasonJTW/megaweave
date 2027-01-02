import { api } from "@/lib/api";
import { ApiError } from "@/lib/apiError";
import {
  LALAMOVE_LANGUAGE,
  sanitizeTwAddress,
  VEHICLE_TYPES,
} from "@/utils/lalamove";

export interface QuotationItem {
  quotationId: string;
  serviceType: string;
  serviceName?: string;
  serviceDescription?: string;
  expiresAt: string;
  priceBreakdown: {
    total: string;
    currency: string;
    base?: string;
    extraMileage?: string;
    surcharge?: string;
  };
  distance: {
    value: string;
    unit: string;
  };
  durationMins?: number;
  stops?: Array<{
    id?: string;
    coordinates: {
      lat: string | number;
      lng: string | number;
    };
    address: string;
  }>;
}

/** Quotes by vehicle; one that Lalamove does not offer on the route is missing. */
export type Quotes = Partial<Record<string, QuotationItem>>;

/** One end of a delivery. `address` may still hold floor details. */
export interface QuoteStop {
  lat: number | string;
  lng: number | string;
  address: string;
}

/** An end as the user is filling it in: it has coordinates once a place was picked. */
export type StopInput = Pick<QuoteStop, "address"> &
  Partial<Pick<QuoteStop, "lat" | "lng">>;

export const isPicked = (stop: StopInput): stop is QuoteStop =>
  stop.lat != null && stop.lng != null;

// A post's coordinates are decimal strings at runtime.
const coordinate = (value: number | string) => Number(value).toFixed(6);

const toStop = ({ lat, lng, address }: QuoteStop) => ({
  coordinates: { lat: coordinate(lat), lng: coordinate(lng) },
  address: sanitizeTwAddress(address),
});

// Taipei calls the 1.75 t truck TRUCK330, the other cities TRUCK175: one vehicle to the user.
function toQuotes(quotations: QuotationItem[]): Quotes {
  const quotes: Quotes = {};
  for (const quotation of quotations) {
    const serviceType =
      quotation.serviceType === "TRUCK330" ? "TRUCK175" : quotation.serviceType;
    quotes[serviceType] = { ...quotation, serviceType };
  }
  return quotes;
}

/** Whether a vehicle can't be booked on this route: the others were quoted, it was not. */
export const isUnavailable = (quotes: Quotes, serviceType: string): boolean =>
  !quotes[serviceType] && Object.keys(quotes).length > 0;

/**
 * The quotes of every vehicle for one route; each is a paid Lalamove request.
 * Never resolves empty: rejects with ApiError when nothing was quoted.
 */
export async function requestQuotes(
  pickup: QuoteStop,
  dropoff: QuoteStop,
): Promise<Quotes> {
  const data = await api<{
    success: boolean;
    quotations?: QuotationItem[];
  }>("/api/lalamove/quotation", {
    method: "POST",
    body: {
      serviceTypes: VEHICLE_TYPES,
      stops: [toStop(pickup), toStop(dropoff)],
      language: LALAMOVE_LANGUAGE,
    },
  });
  if (!data.success || !data.quotations?.length) throw new ApiError(data);
  return toQuotes(data.quotations);
}

/** The quote to show for a vehicle: its own, or the first one when it was not quoted. */
export function pickQuote(
  quotes: Quotes,
  serviceType: string,
): QuotationItem | undefined {
  return quotes[serviceType] ?? Object.values(quotes)[0];
}

export function hasQuoteExpired(
  quote: QuotationItem,
  now = Date.now(),
): boolean {
  return !!quote.expiresAt && new Date(quote.expiresAt).getTime() <= now;
}
