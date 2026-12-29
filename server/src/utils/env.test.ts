import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import webpush from "web-push";
import { assertEnvAtBoot, validateEnv } from "./env";

const developmentEnv = dotenv.parse(
  fs.readFileSync(path.resolve(__dirname, "../../.env.example")),
);

const productionSharedKeys = [
  "OPENAI_API_KEY",
  "ACCESS_KEY",
  "SECRET_ACCESS_KEY",
  "ECPAY_MERCHANT_ID",
  "ECPAY_HASH_KEY",
  "ECPAY_HASH_IV",
  "ECPAY_HOST",
  "LALAMOVE_API_KEY",
  "LALAMOVE_API_SECRET",
  "DB_PASSWORD",
];
const apiKeys = ["GOOGLE_CLIENT_ID", "CORS_ORIGINS", "ECPAY_RETURN_URL"];
const workerKeys = ["RESEND_API_KEY"];
// The development template turns on the phones' plain-HTTP listener; production refuses it.
const { DEV_HTTP_PORT: _devHttpPort, ...developmentWithoutLanHttp } =
  developmentEnv;
const productionEnv = {
  ...developmentWithoutLanHttp,
  NODE_ENV: "production",
  ...Object.fromEntries(
    [...productionSharedKeys, ...apiKeys, ...workerKeys].map((key) => [
      key,
      "dummy-production-value",
    ]),
  ),
};

describe("validateEnv", () => {
  it.each(["api", "worker"] as const)(
    "accepts the committed development template for %s",
    (role) => {
      expect(() => validateEnv(developmentEnv, role)).not.toThrow();
    },
  );
  it.each(["api", "worker"] as const)(
    "accepts the E2E environment for %s",
    (role) => {
      const env = dotenv.parse(
        fs.readFileSync(path.resolve(__dirname, "../../e2e.env")),
      );
      expect(() => validateEnv(env, role)).not.toThrow();
    },
  );

  it.each(["api", "worker"] as const)(
    "accepts complete production settings for %s",
    (role) => {
      expect(() => validateEnv(productionEnv, role)).not.toThrow();
    },
  );

  it.each(productionSharedKeys)(
    "requires production %s for both roles",
    (key) => {
      for (const role of ["api", "worker"] as const) {
        const env = { ...productionEnv, [key]: undefined };
        expect(() => validateEnv(env, role)).toThrow(key);
      }
    },
  );

  it.each(apiKeys)("requires production %s only for the API", (key) => {
    const env = { ...productionEnv, [key]: undefined };
    expect(() => validateEnv(env, "api")).toThrow(key);
    expect(() => validateEnv(env, "worker")).not.toThrow();
  });

  it.each(workerKeys)(
    "requires production %s for workers, including inline workers",
    (key) => {
      const env = { ...productionEnv, [key]: undefined };
      expect(() => validateEnv(env, "worker")).toThrow(key);
      expect(() => validateEnv(env, "api")).not.toThrow();
      expect(() =>
        validateEnv({ ...env, RUN_WORKERS_INLINE: "true" }, "api"),
      ).toThrow(key);
    },
  );

  it.each([...productionSharedKeys, ...apiKeys, ...workerKeys])(
    "permits blank production-only %s in development",
    (key) => {
      for (const role of ["api", "worker"] as const) {
        expect(() =>
          validateEnv({ ...developmentEnv, [key]: "" }, role),
        ).not.toThrow();
      }
    },
  );
  it.each([
    "DB_HOST",
    "DB_USER",
    "DB_DATABASE",
    "REDIS_CACHE_URL",
    "REDIS_QUEUE_URL",
    "REDIS_VECTOR_URL",
    "BUCKET_NAME",
    "STAGING_BUCKET_NAME",
    "BUCKET_REGION",
  ])("requires infrastructure %s in both roles", (key) => {
    for (const role of ["api", "worker"] as const) {
      expect(() =>
        validateEnv({ ...developmentEnv, [key]: undefined }, role),
      ).toThrow(key);
    }
  });

  it("reports all invalid keys together without disclosing values", () => {
    const env = {
      ...productionEnv,
      DB_HOST: undefined,
      REDIS_QUEUE_URL: "secret-invalid-url-value",
      SECRET_ACCESS_KEY: "secret-access-key-value",
      OPENAI_API_KEY: undefined,
    };
    let message = "";
    try {
      validateEnv(env, "api");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("DB_HOST");
    expect(message).toContain("REDIS_QUEUE_URL");
    expect(message).toContain("OPENAI_API_KEY");
    expect(message).not.toContain("secret-invalid-url-value");
    expect(message).not.toContain("secret-access-key-value");
  });

  it("lets development serve phones over plain HTTP on DEV_HTTP_PORT", () => {
    expect(developmentEnv.DEV_HTTP_PORT).toBe("8450");
    expect(() =>
      validateEnv({ ...developmentEnv, DEV_HTTP_PORT: undefined }, "api"),
    ).not.toThrow();
    expect(() =>
      validateEnv({ ...developmentEnv, DEV_HTTP_PORT: "lan" }, "api"),
    ).toThrow("DEV_HTTP_PORT");
  });

  it("refuses DEV_HTTP_PORT in production, so the API never serves plain HTTP there", () => {
    for (const role of ["api", "worker"] as const) {
      expect(() =>
        validateEnv({ ...productionEnv, DEV_HTTP_PORT: "8450" }, role),
      ).toThrow("DEV_HTTP_PORT");
    }
  });

  it.each(["api", "worker"] as const)("checks METRICS_PORT for %s", (role) => {
    const withPort = (METRICS_PORT: string) => () =>
      validateEnv({ ...productionEnv, METRICS_PORT }, role);
    expect(withPort("9464")).not.toThrow();
    expect(withPort("metrics")).toThrow("METRICS_PORT");
    expect(withPort("94640")).toThrow("METRICS_PORT");
  });

  it.each(["localhost:6379", "http://localhost:6379", "redis:localhost"])(
    "rejects invalid Redis address %s",
    (value) => {
      expect(() =>
        validateEnv({ ...developmentEnv, REDIS_CACHE_URL: value }, "api"),
      ).toThrow("REDIS_CACHE_URL");
    },
  );

  it("accepts secure Redis URLs", () => {
    expect(() =>
      validateEnv(
        { ...developmentEnv, REDIS_CACHE_URL: "rediss://localhost:6379" },
        "api",
      ),
    ).not.toThrow();
  });

  it.each(["abc", "1.5", ""])("rejects non-integer DB_PORT %s", (value) => {
    expect(() =>
      validateEnv({ ...developmentEnv, DB_PORT: value }, "api"),
    ).toThrow("DB_PORT");
  });

  it("permits DB_PORT to be unset", () => {
    expect(() =>
      validateEnv({ ...developmentEnv, DB_PORT: undefined }, "api"),
    ).not.toThrow();
  });

  it.each([...productionSharedKeys, ...apiKeys, ...workerKeys])(
    "rejects blank production %s",
    (key) => {
      expect(() =>
        validateEnv(
          { ...productionEnv, [key]: "   " },
          workerKeys.includes(key) ? "worker" : "api",
        ),
      ).toThrow(key);
    },
  );
});

describe("validateEnv VAPID settings", () => {
  const keys = webpush.generateVAPIDKeys();
  const vapid = {
    VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
    VAPID_SUBJECT: "mailto:push@megaweave.test",
  };

  it.each(["api", "worker"] as const)(
    "accepts production without VAPID settings (Push off) for %s",
    (role) => {
      expect(() => validateEnv(productionEnv, role)).not.toThrow();
    },
  );

  it.each(["api", "worker"] as const)(
    "accepts a complete VAPID key pair for %s",
    (role) => {
      expect(() =>
        validateEnv({ ...productionEnv, ...vapid }, role),
      ).not.toThrow();
    },
  );

  it.each(Object.keys(vapid))("rejects VAPID settings without %s", (key) => {
    expect(() =>
      validateEnv({ ...productionEnv, ...vapid, [key]: "" }, "worker"),
    ).toThrow(key);
  });

  it.each([
    ["VAPID_PUBLIC_KEY", "not-a-key"],
    ["VAPID_PUBLIC_KEY", keys.privateKey],
    ["VAPID_PRIVATE_KEY", keys.publicKey],
    ["VAPID_SUBJECT", "push@megaweave.test"],
    ["VAPID_SUBJECT", "http://megaweave.test"],
  ])("rejects a malformed %s", (key, value) => {
    expect(() =>
      validateEnv({ ...productionEnv, ...vapid, [key]: value }, "api"),
    ).toThrow(key);
  });
});

describe("assertEnvAtBoot", () => {
  afterEach(() => jest.restoreAllMocks());

  it("logs invalid configuration once and exits with status 1", () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const exit = jest.fn();
    assertEnvAtBoot(
      "api",
      { ...developmentEnv, DB_HOST: undefined, REDIS_QUEUE_URL: undefined },
      exit,
    );
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("DB_HOST"));
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("REDIS_QUEUE_URL"),
    );
  });

  it("does not log or exit for valid configuration", () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const exit = jest.fn();
    assertEnvAtBoot("worker", developmentEnv, exit);
    expect(exit).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
