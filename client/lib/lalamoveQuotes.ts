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

/** Quotes by service type. Where one of the two trucks was quoted, both are here. */
export type Quotes = Partial<Record<string, QuotationItem>>;

/** One end of a delivery. `address` may still hold floor details. */
export interface QuoteStop {
  lat: number | string;
  lng: number | string;
  address: string;
}

// parseFloat, not Number: a post's coordinates are decimal strings at runtime, so
// LalamoveQuotation's made-up destination (`post.lat + 0.02`) arrives as
// "25.033900000.02", and the server reads the leading number of that.
const coordinate = (value: number | string) =>
  parseFloat(String(value)).toFixed(6);

const toStop = ({ lat, lng, address }: QuoteStop) => ({
  coordinates: { lat: coordinate(lat), lng: coordinate(lng) },
  address: sanitizeTwAddress(address),
});

// FIXME: [Lalamove TW API Regional Limitation] Taipei only quotes TRUCK330 and central/south
// Taiwan only TRUCK175, so the two trucks fill in for each other at the same price until
// Lalamove support clarifies whether 1.75T and 3.49T can be told apart.
function toQuotes(quotations: QuotationItem[]): Quotes {
  const quotes: Quotes = {};
  for (const quotation of quotations) quotes[quotation.serviceType] = quotation;

  const { TRUCK175: small, TRUCK330: big } = quotes;
  if (big && !small) quotes.TRUCK175 = { ...big, serviceType: "TRUCK175" };
  if (small && !big) quotes.TRUCK330 = { ...small, serviceType: "TRUCK330" };
  return quotes;
}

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
