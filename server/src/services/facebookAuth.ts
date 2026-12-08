import { createHmac } from "crypto";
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
