import type { SentryBuildOptions } from "@sentry/nextjs";

// E2E builds turn Sentry off (client/e2e.env). Without this, a local one reads the token in
// .env.sentry-build-plugin and uploads its source maps to the production project.
const sentryEnabled = process.env.NEXT_PUBLIC_SENTRY_ENABLED !== "false";

/** What `next build` does with Sentry (next.config.ts) */
export const sentryBuildOptions: SentryBuildOptions = {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: "megaweaving",

  project: "javascript-nextjs",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // `disable` turns off uploads, releases and telemetry together. The top-level options can't
  // turn off the plugin's `releases set-commits` call.
  sourcemaps: { disable: !sentryEnabled },
  webpack: { unstable_sentryWebpackPluginOptions: { disable: !sentryEnabled } },

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  // Automatically tree-shake Sentry logger statements to reduce bundle size
  disableLogger: true,

  // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
  // See the following for more information:
  // https://docs.sentry.io/product/crons/
  // https://vercel.com/docs/cron-jobs
  automaticVercelMonitors: true,
};
