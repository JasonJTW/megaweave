//* 發給使用者的 Lalamove 報價：結帳的價格、期限、車型與起訖點只認這裡存的，不認 client 傳來的
import { z } from "zod";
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

const coordinate = (limit: number) =>
  z
    .union([z.number(), z.string().trim().min(1)])
    .transform(Number)
    .pipe(z.number().min(-limit).max(limit));

/** A stop a driver can be sent to, in a quotation request and in Lalamove's answer. */
export const StopSchema = z.object({
  address: z.string().trim().min(1),
  coordinates: z.object({ lat: coordinate(90), lng: coordinate(180) }),
});
const toStop = ({
  address,
  coordinates,
}: z.infer<typeof StopSchema>): QuotedStop => ({ address, ...coordinates });

/** A quotation checkout can book: a whole-dollar price, still valid, one pickup and one drop-off. */
const BookableQuotationSchema = z
  .object({
    quotationId: z.string().min(1),
    serviceType: z.string().min(1),
    priceBreakdown: z.object({
      total: z
        .union([z.number(), z.string().regex(/^\d+(\.\d+)?$/)])
        .transform(Number)
        .pipe(z.number().int().positive()),
      currency: z.literal("TWD"),
    }),
    expiresAt: z
      .string()
      .min(1)
      .pipe(z.coerce.date())
      .refine((at) => at.getTime() > Date.now(), "has passed"),
    stops: z.tuple([StopSchema, StopSchema]),
  })
  .transform(
    ({
      quotationId,
      serviceType,
      priceBreakdown,
      expiresAt,
      stops: [pickup, dropoff],
    }): IssuedQuote => ({
      quotationId,
      serviceType,
      feeTotal: priceBreakdown.total,
      expiresAt,
      pickup: toStop(pickup),
      dropoff: toStop(dropoff),
    }),
  );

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
      const { data: quote, error } =
        BookableQuotationSchema.safeParse(quotation);
      if (!quote) {
        console.warn(
          `[Lalamove Quote] Quotation ${quotation.quotationId} can't be booked: ${error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; ")}`,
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
