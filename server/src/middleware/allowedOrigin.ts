import type { RequestHandler } from "express";
import { HttpError } from "../utils/httpError";

/**
 * Refuses a request that a page of another site sent. For the routes that sign someone in: a
 * form on another site can post there, and the answer's cookies would sign its visitor in to
 * an account of the attacker's choosing. Every other route is safe without this, as browsers
 * send our cookies (SameSite=Lax) with no cross-site POST. Browsers always send `Origin` with
 * a POST; the app and other non-browser clients send none and hold no cookies to abuse.
 */
export function requireAllowedOrigin(allowed: string[]): RequestHandler {
  return (req, _res, next) => {
    const origin = req.get("Origin");
    if (origin !== undefined && !allowed.includes(origin)) {
      return next(
        new HttpError(403, "FORBIDDEN", "Requests from this site are refused"),
      );
    }
    next();
  };
}
