//* App 的付款中繼頁：綠界只收表單 POST，App 內的瀏覽器只能開網址，
//* 所以結帳時把自動送出的表單存在 Redis，換一個短效、猜不到的網址給 App 開啟
import { randomBytes } from "crypto";
import { getCacheRedisClient } from "../../utils/redis";
import type { PaymentSessionResult } from "./types";

const TTL_SECONDS = 10 * 60;
const TOKEN = /^[\w-]{43}$/;
const keyOf = (token: string) => `payment_page:${token}`;

const page = (body: string) =>
  `<!DOCTYPE html>
<html lang="zh-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>megaweaving</title>
<style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#23361A;background:#F4F5F3}p{margin:4px 24px}</style>
</head>
<body>
${body}
</body>
</html>`;

/** Keeps the session's auto-submitting form for a few minutes; returns the token it is read by. */
export async function savePaymentPage(
  session: PaymentSessionResult,
): Promise<string> {
  if (!session.htmlForm) throw new Error("The payment session has no form");
  const token = randomBytes(32).toString("base64url");
  await getCacheRedisClient().set(keyOf(token), session.htmlForm, {
    EX: TTL_SECONDS,
  });
  return token;
}

/** The page that sends the browser to the payment provider, or null once it is gone. */
export async function readPaymentPage(token: string): Promise<string | null> {
  if (!TOKEN.test(token)) return null;
  const form = await getCacheRedisClient().get(keyOf(token));
  return form === null
    ? null
    : page(
        `<p>正在前往綠界安全付款頁⋯</p><p lang="en">Taking you to ECPay…</p>${form}`,
      );
}

/** Where the app's browser ends up after paying: the app itself shows the result. */
export const APP_RETURN_PAGE = page(
  `<p>請關閉這個頁面，回到 App 查看付款結果。</p><p lang="en">Close this page to see the result in the app.</p>`,
);

/**
 * The app's return page, on the public origin of this API: that of ECPay's callback
 * (ECPAY_RETURN_URL), as the website's result URL may be on the client's host. Undefined
 * when it is not set, and then the provider uses its default.
 */
export function appReturnUrl(): string | undefined {
  const callbackUrl = process.env.ECPAY_RETURN_URL;
  return callbackUrl
    ? new URL("/api/payments/ecpay/app-return", callbackUrl).toString()
    : undefined;
}

/** For pages served from the API's origin: inline script and style only, never cached or framed. */
export const PAGE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
};
