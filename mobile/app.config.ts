import type { ConfigContext, ExpoConfig } from "expo/config";

// Two installs that live side by side on one phone:
//
//   APP_VARIANT=production  Megaweaving (com.megaweaving.app): the app.json values, built
//                           Release against the production API (pnpm run ios:release).
//   anything else           MegaNightly (com.megaweaving.app.dev): the development build
//                           that loads its JavaScript from Metro (pnpm run ios, pnpm exec expo start).
//
// Development is the default so `pnpm exec expo start` and `pnpm exec expo run:ios` need no variable.
export const APP_VARIANT =
  process.env.APP_VARIANT === "production" ? "production" : "development";

const NIGHTLY = {
  name: "MegaNightly",
  scheme: "meganightly",
  bundleIdentifier: "com.megaweaving.app.dev",
  icon: "./assets/images/icon-nightly.png",
  iosIcon: "./assets/meganightly.icon",
  androidForeground: "./assets/images/android-icon-foreground-nightly.png",
  splashImage: "./assets/images/splash-icon-nightly.png",
  // Night background in light and dark mode alike (src/components/animated-icon.tsx).
  background: "#1A1340",
};

// Sign in with Google and Facebook. All public values: they ship inside the app.
const SOCIAL = {
  // The web client's OAuth client (server GOOGLE_CLIENT_ID): the audience of the id
  // tokens the server verifies.
  googleWebClientId:
    "131624534272-962qm4uqvukjtiv39v7dtua3lp9bkrcd.apps.googleusercontent.com",
  // One iOS OAuth client per bundle id, in the same Google Cloud project as the web one.
  googleIosClientId: {
    production:
      "131624534272-6h3pl43oebg45pidt1kh5gbpjqtgtr3t.apps.googleusercontent.com",
    development:
      "131624534272-53doc5jbjv4lvrvb5esvn31sbe783u61.apps.googleusercontent.com",
  },
  facebookAppId: "579393365235075",
  facebookClientToken: "4e95d6e3f1d30c233643ed2aaac77654",
};

// Native config for Google and Facebook sign-in; a provider without its ids is left out,
// and its button reports that it is not set up (src/lib/social-sign-in.ts).
function socialPlugins(): { plugins: ExpoConfig["plugins"]; extra: object } {
  const plugins: NonNullable<ExpoConfig["plugins"]> = [];
  const googleIosClientId = SOCIAL.googleIosClientId[APP_VARIANT];
  if (googleIosClientId) {
    const prefix = googleIosClientId.replace(
      /\.apps\.googleusercontent\.com$/,
      "",
    );
    plugins.push([
      "@react-native-google-signin/google-signin",
      { iosUrlScheme: `com.googleusercontent.apps.${prefix}` },
    ]);
  }
  if (SOCIAL.facebookClientToken) {
    plugins.push([
      "react-native-fbsdk-next",
      {
        appID: SOCIAL.facebookAppId,
        clientToken: SOCIAL.facebookClientToken,
        displayName: "Megaweaving",
        scheme: `fb${SOCIAL.facebookAppId}`,
        // Login only: no analytics events, no advertising id, no tracking prompt.
        autoLogAppEventsEnabled: false,
        advertiserIDCollectionEnabled: false,
        iosUserTrackingPermission: false,
      },
    ]);
  }
  return {
    plugins,
    extra: {
      googleWebClientId: SOCIAL.googleWebClientId,
      googleIosClientId: googleIosClientId || undefined,
      facebookReady: Boolean(SOCIAL.facebookClientToken),
    },
  };
}

// Over-the-air updates (EAS Update), Megaweaving only: MegaNightly gets its JavaScript
// from Metro. The app is built with Xcode rather than EAS Build, so the channel is set here.
// The fingerprint changes with the native code, so an update that needs a reinstall is
// never delivered to an app that cannot run it.
function remoteUpdates(
  projectId: string,
): Pick<ExpoConfig, "updates" | "runtimeVersion"> {
  return {
    updates: {
      url: `https://u.expo.dev/${projectId}`,
      requestHeaders: { "expo-channel-name": "production" },
    },
    runtimeVersion: { policy: "fingerprint" },
  };
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const social = socialPlugins();
  const base = {
    ...(config as ExpoConfig),
    plugins: [
      ...((config as ExpoConfig).plugins ?? []),
      ...(social.plugins ?? []),
    ],
  };
  const extra = { ...base.extra, ...social.extra, appVariant: APP_VARIANT };
  if (APP_VARIANT === "production") {
    return { ...base, extra, ...remoteUpdates(base.extra?.eas?.projectId) };
  }

  return {
    ...base,
    extra,
    scheme: NIGHTLY.scheme,
    icon: NIGHTLY.icon,
    ios: {
      ...base.ios,
      bundleIdentifier: NIGHTLY.bundleIdentifier,
      icon: NIGHTLY.iosIcon,
      // Only the home-screen name: changing `name` would rename the Xcode project, and
      // every switch between the variants would then rebuild from scratch.
      infoPlist: { ...base.ios?.infoPlist, CFBundleDisplayName: NIGHTLY.name },
    },
    android: {
      ...base.android,
      package: NIGHTLY.bundleIdentifier,
      adaptiveIcon: {
        ...base.android?.adaptiveIcon,
        backgroundColor: NIGHTLY.background,
        foregroundImage: NIGHTLY.androidForeground,
      },
    },
    plugins: base.plugins?.map((plugin) =>
      Array.isArray(plugin) && plugin[0] === "expo-splash-screen"
        ? [
            plugin[0],
            {
              ...plugin[1],
              image: NIGHTLY.splashImage,
              backgroundColor: NIGHTLY.background,
              dark: { backgroundColor: NIGHTLY.background },
            },
          ]
        : plugin,
    ),
  };
};
