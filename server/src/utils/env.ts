// server/src/utils/env.ts
import { z } from "zod";

const nonEmpty = z.string().trim().min(1);
const redisUrl = z.url({ protocol: /^rediss?$/, hostname: /.+/ });
function createEnvSchema(env: NodeJS.ProcessEnv, role: "api" | "worker") {
  const production = env.NODE_ENV === "production";
  const productionValue = production ? nonEmpty : z.string().optional();
  const apiValue =
    production && role === "api" ? nonEmpty : z.string().optional();
  const workerValue =
    production && (role === "worker" || env.RUN_WORKERS_INLINE === "true")
      ? nonEmpty
      : z.string().optional();

  return z.object({
    DB_HOST: nonEmpty,
    DB_USER: nonEmpty,
    DB_DATABASE: nonEmpty,
    DB_PORT: z
      .string()
      .regex(/^[+-]?\d+$/)
      .optional(),
    REDIS_CACHE_URL: redisUrl,
    REDIS_QUEUE_URL: redisUrl,
    REDIS_VECTOR_URL: redisUrl,
    BUCKET_NAME: nonEmpty,
    STAGING_BUCKET_NAME: nonEmpty,
    BUCKET_REGION: nonEmpty,
    OPENAI_API_KEY: productionValue,
    ACCESS_KEY: productionValue,
    SECRET_ACCESS_KEY: productionValue,
    ECPAY_MERCHANT_ID: productionValue,
    ECPAY_HASH_KEY: productionValue,
    ECPAY_HASH_IV: productionValue,
    ECPAY_HOST: productionValue,
    LALAMOVE_API_KEY: productionValue,
    LALAMOVE_API_SECRET: productionValue,
    DB_PASSWORD: productionValue,
    GOOGLE_CLIENT_ID: apiValue,
    CORS_ORIGINS: apiValue,
    ECPAY_RETURN_URL: apiValue,
    RESEND_API_KEY: workerValue,
    // Development only: a plain-HTTP listener for the mobile dev build on the LAN
    // (server.ts). Refused in production, where the API must only serve HTTPS.
    DEV_HTTP_PORT: production
      ? z.never().optional()
      : z.string().regex(/^\d+$/).optional(),
  });
}

export type ValidatedEnv = z.infer<ReturnType<typeof createEnvSchema>>;

/** Validate boot configuration without including supplied values in errors. */
export function validateEnv(
  env: NodeJS.ProcessEnv,
  role: "api" | "worker",
): ValidatedEnv {
  const schema = createEnvSchema(env, role);
  const result = schema.safeParse(env);
  if (!result.success) {
    const names = [
      ...new Set(result.error.issues.map((issue) => issue.path[0])),
    ];
    throw new Error(`Invalid environment variables: ${names.join(", ")}`);
  }
  return result.data;
}

/** Return false if an injected exit callback returns, so boot cannot continue. */
export function assertEnvAtBoot(
  role: "api" | "worker",
  env: NodeJS.ProcessEnv = process.env,
  exit: (code: number) => void = process.exit,
): boolean {
  try {
    validateEnv(env, role);
    return true;
  } catch (error) {
    console.error((error as Error).message);
    exit(1);
    return false;
  }
}

/**
 * Reads a required environment variable, throwing if it is missing or blank.
 *
 * Used for values where a hardcoded fallback would be dangerous — e.g. payment
 * gateway credentials, where silently falling back to a public sandbox key
 * would let anyone forge a valid payment callback signature.
 */
export function requireEnv(
  name: string,
  scope: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env[name];

  if (!value || value.trim() === "") {
    throw new Error(
      `[${scope}] Missing required env var "${name}". ` +
        `Set it in your .env file before starting the process — ` +
        `this value has no safe default.`,
    );
  }

  return value;
}

/** Public site origin for links in notifications and emails */
export function getAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return env.NEXT_PUBLIC_HOSTNAME || "https://megaweaving.net";
}
