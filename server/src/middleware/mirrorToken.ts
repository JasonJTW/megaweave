//* middleware/mirrorToken.ts
//* The fb-mirror job authenticates with a long-lived bearer token (ADR 0015). The server keeps
//* only its SHA-256 hex digest (MIRROR_API_TOKEN_SHA256); an unset digest disables the API.
import { createHash, timingSafeEqual } from "node:crypto";
import { RequestHandler } from "express";
import { HttpError } from "../utils/httpError";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export const requireMirrorToken: RequestHandler = (req, _res, next) => {
  const expectedHex = process.env.MIRROR_API_TOKEN_SHA256?.trim().toLowerCase();
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ")
    ? header.slice("Bearer ".length).trim()
    : "";

  if (!expectedHex || !/^[0-9a-f]{64}$/.test(expectedHex) || !token) {
    return next(new HttpError(401, "UNAUTHENTICATED", "Mirror token required"));
  }
  if (!timingSafeEqual(digest(token), Buffer.from(expectedHex, "hex"))) {
    return next(new HttpError(401, "UNAUTHENTICATED", "Invalid mirror token"));
  }
  next();
};

/** The user Mirrored Posts are created as (MegaBot); MIRROR_BOT_USER_ID */
export function mirrorBotUserId(): number {
  const id = Number(process.env.MIRROR_BOT_USER_ID);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(
      503,
      "SERVICE_UNAVAILABLE",
      "MIRROR_BOT_USER_ID is not configured",
    );
  }
  return id;
}
