//* Settings come from the environment, or from services/fb-mirror/.env when it exists.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface Config {
  /** The platform's origin, e.g. https://megaweaving.net */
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (env === process.env && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

  const apiToken = env.MIRROR_API_TOKEN?.trim();
  if (!apiToken) throw new Error("MIRROR_API_TOKEN is not set (see services/fb-mirror/.env.example)");

  return {
    apiBaseUrl: (env.MIRROR_API_BASE_URL?.trim() || "https://megaweaving.net").replace(/\/+$/, ""),
    apiToken,
    dataDir: env.FB_MIRROR_DATA_DIR?.trim() || path.join(homedir(), ".local", "share", "fb-mirror"),
    cdpPort: Number(env.CDP_PORT) || 9222,
    googleMapsApiKey: env.GOOGLE_MAPS_API_KEY?.trim() || null,
  };
}
