import { spawnSync } from "node:child_process";
import path from "node:path";

const required = [
  "DB_USER",
  "DB_DATABASE",
  "BUCKET_NAME",
  "STAGING_BUCKET_NAME",
  "BUCKET_REGION",
  "OPENAI_API_KEY",
  "ACCESS_KEY",
  "SECRET_ACCESS_KEY",
  "ECPAY_HASH_KEY",
  "ECPAY_HASH_IV",
  "ECPAY_HOST",
  "LALAMOVE_API_KEY",
  "LALAMOVE_API_SECRET",
  "DB_PASSWORD",
  "GOOGLE_CLIENT_ID",
  "CORS_ORIGINS",
  "ECPAY_RETURN_URL",
  "RESEND_API_KEY",
];

describe.each(["server.ts", "worker.ts"])("%s boot configuration", (entry) => {
  it("reports all invalid names before loading application or Redis modules", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      REDIS_CACHE_URL: "redis://localhost:6379",
      REDIS_VECTOR_URL: "redis://localhost:6381",
      ...Object.fromEntries(required.map((name) => [name, "dummy-value"])),
    };
    const child = spawnSync(
      process.execPath,
      ["-r", "ts-node/register/transpile-only", path.join(__dirname, entry)],
      {
        cwd: path.join(__dirname, ".."),
        env,
        encoding: "utf8",
        timeout: 10000,
      },
    );

    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    const errors = child.stderr.trim().split("\n");
    expect(errors).toHaveLength(1);
    //* JSON: the production log is in place before anything else can write
    expect(JSON.parse(errors[0]).message).toMatch(
      /^Invalid environment variables:/,
    );
    for (const name of ["DB_HOST", "REDIS_QUEUE_URL", "ECPAY_MERCHANT_ID"])
      expect(errors[0]).toContain(name);
    expect(child.stderr).not.toContain("dummy-value");
    expect(child.stdout).not.toContain("Cors Origins");
  });
});
