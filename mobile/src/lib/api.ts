import Constants from "expo-constants";

// The dev server's plain-HTTP listener for phones on the LAN (DEV_HTTP_PORT in
// server/.env.development): a phone does not trust the Mac's mkcert HTTPS certificate.
const DEV_API_PORT = 8450;
// The dev S3 mock's bucket (docker-compose.dev.yml). It listens on 127.0.0.1 only, so a
// phone gets no images from it and the cards show their placeholder.
const DEV_CDN_PATH = ":9000/megaweave-dev";

export const PRODUCTION_API_URL = "https://api.megaweaving.net";
export const PRODUCTION_CDN_URL = "https://assets.megaweaving.net";

type BaseUrlInputs = {
  configured?: string;
  appVariant?: unknown;
  metroHostUri?: string;
  isDev: boolean;
};

// Where requests go, in order:
// 1. EXPO_PUBLIC_API_URL (tunnels, a staging server).
// 2. The production variant (Megaweaving, app.config.ts) calls the production API, so a
//    Release build without the variable still works instead of failing on launch.
// 3. In dev, the Mac running Metro: the phone can't reach it as "localhost" (that is the
//    phone itself), so the host comes from the Metro address the app connected to,
//    e.g. "192.168.3.117:8081".
export function resolveBaseUrl(inputs: BaseUrlInputs): string {
  return resolveUrl(inputs, PRODUCTION_API_URL, `:${DEV_API_PORT}`, "API");
}

// Where post images come from (the server's CLOUDFRONT_URL), resolved like the API.
export function resolveCdnUrl(inputs: BaseUrlInputs): string {
  return resolveUrl(inputs, PRODUCTION_CDN_URL, DEV_CDN_PATH, "CDN");
}

function resolveUrl(
  { configured, appVariant, metroHostUri, isDev }: BaseUrlInputs,
  production: string,
  devSuffix: string,
  name: string,
): string {
  if (configured) return configured.replace(/\/$/, "");
  if (appVariant === "production") return production;

  const metroHost = metroHostUri?.split(":")[0];
  if (isDev && metroHost) return `http://${metroHost}${devSuffix}`;

  throw new Error(`EXPO_PUBLIC_${name}_URL is not set`);
}

const environment = {
  appVariant: Constants.expoConfig?.extra?.appVariant,
  metroHostUri: Constants.expoConfig?.hostUri,
  isDev: __DEV__,
};
export const API_BASE_URL = resolveBaseUrl({
  ...environment,
  configured: process.env.EXPO_PUBLIC_API_URL,
});
export const CDN_BASE_URL = resolveCdnUrl({
  ...environment,
  configured: process.env.EXPO_PUBLIC_CDN_URL,
});

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    /** Values for the code's translation (useApiErrorMessage in src/i18n/display.ts). */
    readonly params?: Record<string, string | number>,
  ) {
    super(`API ${status}${code ? ` ${code}` : ""}`);
  }
}

// The session token every request carries, and what happens when the server rejects it.
// Only AuthProvider (src/lib/auth.tsx) sets these; screens just call apiGet/apiPost.
let authToken: string | null = null;
let handleUnauthorized: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

/** For the Socket.IO handshake, the one thing that does not go through `request`. */
export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  handleUnauthorized = handler;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // The token this request carries; the shared one may change while it is in flight.
  const sentToken = authToken;
  const headers = new Headers(init.headers);
  if (sentToken) headers.set("Authorization", `Bearer ${sentToken}`);

  const response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });
  if (!response.ok) {
    // The server's error body is { code, errorMessage }; show the code, never errorMessage.
    const body = await response.json().catch(() => undefined);
    // A 401 on a request that carried the current token means that session expired or
    // was revoked. A 401 without a token is a wrong password, and a 401 for an older
    // token arriving late must not sign out the session that replaced it.
    if (response.status === 401 && sentToken && sentToken === authToken) {
      handleUnauthorized?.();
    }
    throw new ApiError(response.status, body?.code, body?.params);
  }
  return response.json() as Promise<T>;
}

// GET a JSON endpoint; usable directly as an SWR fetcher: useSWR("/api/categories", apiGet).
export function apiGet<T>(path: string): Promise<T> {
  return request<T>(path);
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  return send<T>("POST", path, body, headers);
}

export function apiPut<T>(path: string, body?: unknown): Promise<T> {
  return send<T>("PUT", path, body);
}

export function apiPatch<T>(path: string, body?: unknown): Promise<T> {
  return send<T>("PATCH", path, body);
}

export function apiDelete<T>(path: string): Promise<T> {
  return send<T>("DELETE", path);
}

function send<T>(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  return request<T>(path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
