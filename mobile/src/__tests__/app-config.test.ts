import type { ConfigContext, ExpoConfig } from "expo/config";

import appJson from "../../app.json";

function loadConfig(variant?: string): ExpoConfig {
  const previous = process.env.APP_VARIANT;
  if (variant) process.env.APP_VARIANT = variant;
  else delete process.env.APP_VARIANT;
  try {
    let config!: ExpoConfig;
    jest.isolateModules(() => {
      const build = jest.requireActual("../../app.config").default;
      config = build({ config: appJson.expo } as unknown as ConfigContext);
    });
    return config;
  } finally {
    if (previous === undefined) delete process.env.APP_VARIANT;
    else process.env.APP_VARIANT = previous;
  }
}

describe("over-the-air updates", () => {
  it("Megaweaving reads the production channel of its EAS project", () => {
    const config = loadConfig("production");
    expect(config.updates).toEqual({
      url: `https://u.expo.dev/${appJson.expo.extra.eas.projectId}`,
      requestHeaders: { "expo-channel-name": "production" },
    });
    expect(config.runtimeVersion).toEqual({ policy: "fingerprint" });
    expect(config.extra?.appVariant).toBe("production");
  });

  it("MegaNightly gets none: its JavaScript comes from Metro", () => {
    const config = loadConfig();
    expect(config.updates).toBeUndefined();
    expect(config.runtimeVersion).toBeUndefined();
  });
});
