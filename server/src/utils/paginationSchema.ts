import { z } from "zod";

const PositiveIntegerQuerySchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().min(1));

/** Client-generated pagination; callers choose their endpoint's default limit. */
export const PaginationQuerySchema = z.object({
  page: PositiveIntegerQuerySchema.default(1),
  limit: PositiveIntegerQuerySchema.pipe(z.number().max(50)).optional(),
});
