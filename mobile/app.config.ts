import type { ConfigContext, ExpoConfig } from "expo/config";

// Two installs that live side by side on one phone:
//
//   APP_VARIANT=production  Megaweaving (com.megaweaving.app): the app.json values, built
//                           Release against the production API (npm run ios:release).
//   anything else           MegaNightly (com.megaweaving.app.dev): the development build
//                           that loads its JavaScript from Metro (npm run ios, npx expo start).
//
// Development is the default so `npx expo start` and `npx expo run:ios` need no variable.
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

export default ({ config }: ConfigContext): ExpoConfig => {
  const base = config as ExpoConfig;
  const extra = { ...base.extra, appVariant: APP_VARIANT };
  if (APP_VARIANT === "production") return { ...base, extra };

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
