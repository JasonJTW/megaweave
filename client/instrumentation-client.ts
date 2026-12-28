// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { takeResetToken } from "@/lib/resetToken";

takeResetToken();

Sentry.init({
  // Off in the E2E build (e2e.env): Replay schedules its flush with a sandbox
  // iframe's setTimeout but cancels it with window.clearTimeout, so it can
  // cancel an unrelated app timer that shares the id. Under Playwright's fake
  // clock both frames number timers from the same base, so it happens often.
  enabled: process.env.NEXT_PUBLIC_SENTRY_ENABLED !== "false",
  dsn: "https://122bcde77d92be9db2aee0725f045ed1@o4510516559872000.ingest.us.sentry.io/4510525763026944",

  // Add optional integrations for additional features
  integrations: [Sentry.replayIntegration()],

  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: 1,
  // Enable logs to be sent to Sentry
  enableLogs: true,

  // Define how likely Replay events are sampled.
  // This sets the sample rate to be 10%. You may want this to be 100% while
  // in development and sample at a lower rate in production
  replaysSessionSampleRate: 0.1,

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: 1.0,

  // Enable sending user PII (Personally Identifiable Information)
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#sendDefaultPii
  sendDefaultPii: true,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
