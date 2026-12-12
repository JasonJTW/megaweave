//* Settings come from the environment, or from services/fb-mirror/.env when it exists, and are
//* validated strictly: a value that is set but invalid is an error, never a silent default.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

export interface Config {
  /** The platform API's origin, e.g. https://api.megaweaving.net (the website itself serves no /api) */
  apiBaseUrl: string;
  /** The raw mirror token; the server keeps only its SHA-256 (MIRROR_API_TOKEN_SHA256) */
  apiToken: string;
  /** Holds runs/<date>/ */
  dataDir: string;
  /** Chrome's remote debugging port; Chrome must be signed in to Facebook */
  cdpPort: number;
  /** Google Places (New) key; without it Mirrored Posts get no location */
  googleMapsApiKey: string | null;
}

const ENV_FILE = path.join(import.meta.dirname, "..", ".env");

const PORT = "CDP_PORT must be a port number";

/** An unset or blank variable is absent; anything else must be valid */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema.optional());

const EnvSchema = z.object({
  MIRROR_API_TOKEN: z.string({ error: "MIRROR_API_TOKEN is not set (see services/fb-mirror/.env.example)" }).trim().min(1, {
    error: "MIRROR_API_TOKEN is not set (see services/fb-mirror/.env.example)",
  }),
  MIRROR_API_BASE_URL: optional(z.url({ protocol: /^https?$/, error: "MIRROR_API_BASE_URL must be an http(s) URL" })),
  FB_MIRROR_DATA_DIR: optional(z.string().trim()),
  CDP_PORT: optional(
    z.coerce
      .number({ error: PORT })
      .int({ error: PORT })
      .min(1, { error: PORT })
      .max(65535, { error: PORT }),
  ),
  GOOGLE_MAPS_API_KEY: optional(z.string().trim()),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (env === process.env && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => issue.message).join("; "));
  const values = parsed.data;

  return {
    apiBaseUrl: (values.MIRROR_API_BASE_URL ?? "https://api.megaweaving.net").replace(/\/+$/, ""),
    apiToken: values.MIRROR_API_TOKEN,
    dataDir: values.FB_MIRROR_DATA_DIR ?? path.join(homedir(), ".local", "share", "fb-mirror"),
    cdpPort: values.CDP_PORT ?? 9222,
    googleMapsApiKey: values.GOOGLE_MAPS_API_KEY ?? null,
  };
}
