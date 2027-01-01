//* 發給使用者的 Lalamove 報價：結帳的價格、期限、車型與起訖點只認這裡存的，不認 client 傳來的
import { getCacheRedisClient } from "../utils/redis";
import type { QuotationResult } from "./lalamove";

export interface QuotedStop {
  address: string;
  lat: number;
  lng: number;
}

export interface IssuedQuote {
  quotationId: string;
  serviceType: string;
  /** TWD, a positive integer */
  feeTotal: number;
  expiresAt: Date;
  pickup: QuotedStop;
  dropoff: QuotedStop;
}

//* 遠長於報價效期（5 分鐘）：過期的報價要答得出「已過期」，而不是「查無此報價」
const TTL_SECONDS = 24 * 60 * 60;
const keyOf = (userId: number, quotationId: string) =>
  `lalamove_quote:${userId}:${quotationId}`;

const toStop = ({
  address,
  coordinates,
}: QuotationResult["stops"][number]): QuotedStop => ({
  address,
  lat: Number(coordinates.lat),
  lng: Number(coordinates.lng),
});

/** Null for a quotation checkout can't book: no whole-dollar price, no expiry, or not one pickup and one drop-off. */
function toIssuedQuote(quotation: QuotationResult): IssuedQuote | null {
  const feeTotal = Number(quotation.priceBreakdown.total);
  const expiresAt = new Date(quotation.expiresAt);
  if (!Number.isInteger(feeTotal) || feeTotal <= 0) return null;
  if (Number.isNaN(expiresAt.getTime())) return null;
  if (quotation.stops.length !== 2) return null;
  return {
    quotationId: quotation.quotationId,
    serviceType: quotation.serviceType,
    feeTotal,
    expiresAt,
    pickup: toStop(quotation.stops[0]),
    dropoff: toStop(quotation.stops[1]),
  };
}

/**
 * Remembers quotations as issued to the user, and returns those: one that can't be booked is
 * left out, so it is neither offered nor accepted at checkout.
 */
export async function issueQuotes<T extends QuotationResult>(
  userId: number,
  quotations: T[],
): Promise<T[]> {
  const redis = getCacheRedisClient();
  const issued = await Promise.all(
    quotations.map(async (quotation) => {
      const quote = toIssuedQuote(quotation);
      if (!quote) {
        console.warn(
          `[Lalamove Quote] Quotation ${quotation.quotationId} can't be booked: total ${quotation.priceBreakdown.total}, expires ${quotation.expiresAt}, ${quotation.stops.length} stops`,
        );
        return [];
      }
      await redis.set(keyOf(userId, quote.quotationId), JSON.stringify(quote), {
        EX: TTL_SECONDS,
      });
      return [quotation];
    }),
  );
  return issued.flat();
}

/** The quotation as it was issued to this user, expired or not; null when it never was. */
export async function findIssuedQuote(
  userId: number,
  quotationId: string,
): Promise<IssuedQuote | null> {
  const stored = await getCacheRedisClient().get(keyOf(userId, quotationId));
  if (stored === null) return null;
  const quote = JSON.parse(stored) as IssuedQuote;
  return { ...quote, expiresAt: new Date(quote.expiresAt) };
}
