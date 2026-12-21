import { createHmac, createPublicKey, type JsonWebKey } from "crypto";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";

const GRAPH_VERSION = "v18.0";
const facebookUserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.email().optional(),
});

type FacebookVerification =
  | { ok: true; user: z.infer<typeof facebookUserSchema> }
  | { ok: false; reason: "invalid" | "unavailable" };

export async function verifyFacebookToken(
  accessToken: string,
  config: { appId?: string; appSecret?: string } = {
    appId: process.env.FACEBOOK_APP_ID,
    appSecret: process.env.FACEBOOK_APP_SECRET,
  },
  fetchImpl: typeof fetch = fetch,
): Promise<FacebookVerification> {
  if (!config.appId || !config.appSecret)
    return { ok: false, reason: "unavailable" };

  try {
    const debugUrl = new URL(
      `https://graph.facebook.com/${GRAPH_VERSION}/debug_token`,
    );
    debugUrl.searchParams.set("input_token", accessToken);
    debugUrl.searchParams.set(
      "access_token",
      `${config.appId}|${config.appSecret}`,
    );
    const debugResponse = await fetchImpl(debugUrl);
    if (debugResponse.status >= 500)
      return { ok: false, reason: "unavailable" };
    if (!debugResponse.ok) return { ok: false, reason: "invalid" };
    const debugBody: unknown = await debugResponse.json();
    if (
      typeof debugBody === "object" &&
      debugBody !== null &&
      "error" in debugBody
    ) {
      return { ok: false, reason: "invalid" };
    }
    const debugData = z
      .object({
        data: z.object({
          is_valid: z.literal(true),
          app_id: z.union([z.string(), z.number()]),
        }),
      })
      .safeParse(debugBody);
    if (
      !debugData.success ||
      String(debugData.data.data.app_id) !== config.appId
    ) {
      return { ok: false, reason: "invalid" };
    }
    const meUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/me`);
    meUrl.searchParams.set("fields", "id,name,email");
    meUrl.searchParams.set("access_token", accessToken);
    meUrl.searchParams.set(
      "appsecret_proof",
      createHmac("sha256", config.appSecret).update(accessToken).digest("hex"),
    );
    const meResponse = await fetchImpl(meUrl);
    if (meResponse.status >= 500) return { ok: false, reason: "unavailable" };
    if (!meResponse.ok) return { ok: false, reason: "invalid" };
    const meBody: unknown = await meResponse.json();
    if (typeof meBody === "object" && meBody !== null && "error" in meBody) {
      return { ok: false, reason: "invalid" };
    }
    const user = facebookUserSchema.safeParse(meBody);
    return user.success
      ? { ok: true, user: user.data }
      : { ok: false, reason: "invalid" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

//* Limited Login (iOS SDK when the user declines App Tracking) returns an OIDC id token instead
// of a Graph access token. It is an RS256 JWT signed by Facebook's published keys
// (https://limited.facebook.com/.well-known/openid-configuration/).
const LIMITED_LOGIN_ISSUER = "https://www.facebook.com";
const LIMITED_LOGIN_JWKS =
  "https://www.facebook.com/.well-known/oauth/openid/jwks/";
const jwksSchema = z.object({
  keys: z.array(
    z.looseObject({ kid: z.string().min(1), kty: z.literal("RSA") }),
  ),
});
//* Facebook's Limited Login tokens stay valid for 90 days, past google-auth-library's
// default cap of one day on a token's lifetime, so the cap is raised to cover them.
const LIMITED_LOGIN_MAX_LIFETIME_SECS = 100 * 24 * 60 * 60;
//* The app sends the token straight after the login sheet closes. Taking only freshly
// issued tokens keeps a token that leaks later (a log, a backup) from signing anyone in
// for the rest of its 90 days.
const LIMITED_LOGIN_MAX_AGE_SECS = 10 * 60;
const limitedClaimsSchema = z.object({
  iat: z.number(),
  sub: z.string().min(1),
  name: z.string().min(1),
  email: z.email().optional(),
});
const jwtVerifier = new OAuth2Client();

export async function verifyFacebookLimitedToken(
  authenticationToken: string,
  config: { appId?: string } = { appId: process.env.FACEBOOK_APP_ID },
  fetchImpl: typeof fetch = fetch,
): Promise<FacebookVerification> {
  if (!config.appId) return { ok: false, reason: "unavailable" };

  let pems: Record<string, string>;
  try {
    const jwksResponse = await fetchImpl(LIMITED_LOGIN_JWKS);
    if (!jwksResponse.ok) return { ok: false, reason: "unavailable" };
    const jwks = jwksSchema.parse(await jwksResponse.json());
    pems = Object.fromEntries(
      jwks.keys.map(({ kid, ...jwk }) => [
        kid,
        createPublicKey({ key: jwk as JsonWebKey, format: "jwk" })
          .export({ type: "spki", format: "pem" })
          .toString(),
      ]),
    );
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  try {
    //* Checks the signature, iat/exp (with clock skew), issuer and audience. Its errors quote
    // the whole token, so they are never logged.
    const ticket = await jwtVerifier.verifySignedJwtWithCertsAsync(
      authenticationToken,
      pems,
      config.appId,
      [LIMITED_LOGIN_ISSUER],
      LIMITED_LOGIN_MAX_LIFETIME_SECS,
    );
    const claims = limitedClaimsSchema.safeParse(ticket.getPayload());
    return claims.success &&
      claims.data.iat >= Date.now() / 1000 - LIMITED_LOGIN_MAX_AGE_SECS
      ? {
          ok: true,
          user: {
            id: claims.data.sub,
            name: claims.data.name,
            email: claims.data.email,
          },
        }
      : { ok: false, reason: "invalid" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
