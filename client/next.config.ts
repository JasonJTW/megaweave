import { withSentryConfig } from "@sentry/nextjs";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { sentryBuildOptions } from "./lib/sentryBuildOptions";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

// Local only (E2E and dev): images come from the local S3 mock, see docs/e2e.md and docs/development.md
const e2eImageOrigin = process.env.E2E_IMAGE_ORIGIN
  ? new URL(process.env.E2E_IMAGE_ORIGIN)
  : undefined;

const nextConfig: NextConfig = {
  /* config options here */
  output: "standalone",
  // A separate build dir lets the E2E dev server run alongside `pnpm run dev`
  distDir: process.env.NEXT_DIST_DIR || ".next",
  experimental: {
    // Next stops `next build`/`next start` (exit 1) under a coding agent when an advisory
    // exists, which fails the pre-push E2E. CI's `pnpm audit` step gates advisories instead.
    agentUpgrade: false,
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "assets.megaweaving.net",
        port: "",
        pathname: "/**",
      },
      ...(e2eImageOrigin
        ? [
            {
              protocol: e2eImageOrigin.protocol.replace(":", "") as "https",
              hostname: e2eImageOrigin.hostname,
              port: e2eImageOrigin.port,
              pathname: "/**",
            },
          ]
        : []),
    ],
    // The local S3 mock resolves to a loopback IP, which the optimizer blocks by default
    dangerouslyAllowLocalIP: Boolean(e2eImageOrigin),
  },
  // No site may frame our pages (clickjacking). X-Frame-Options covers browsers without frame-ancestors.
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      ],
    },
  ],
  turbopack: {
    root: __dirname,
  },
  // Strip console.log (and other non-essential console.*) in production builds.
  // console.error and console.warn are preserved for Sentry and runtime diagnostics.
  compiler: {
    removeConsole:
      process.env.NODE_ENV === "production"
        ? { exclude: ["error", "warn"] }
        : false,
  },
};

export default withSentryConfig(withNextIntl(nextConfig), sentryBuildOptions);
