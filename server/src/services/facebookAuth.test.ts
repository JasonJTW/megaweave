import { createHmac } from "crypto";
import { verifyFacebookToken } from "./facebookAuth";

const token = "facebook-user-token";
const config = { appId: "12345", appSecret: "facebook-app-secret" };
const user = {
  id: "facebook-user-id",
  name: "Facebook User",
  email: "facebook@example.com",
};
const debugData = { data: { is_valid: true, app_id: config.appId } };
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("verifyFacebookToken", () => {
  let logs: jest.SpyInstance[];

  beforeEach(() => {
    logs = ["log", "warn", "error"].map((method) =>
      jest
        .spyOn(console, method as "log" | "warn" | "error")
        .mockImplementation(() => {}),
    );
  });

  afterEach(() => {
    const output = JSON.stringify(logs.flatMap((log) => log.mock.calls));
    logs.forEach((log) => log.mockRestore());
    for (const sensitive of [token, config.appSecret, user.email]) {
      expect(output).not.toContain(sensitive);
    }
  });
  it("authenticates an app-bound token with the app secret before reading its user", async () => {
    const fetchImpl = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(response(debugData))
      .mockResolvedValueOnce(response(user));

    expect(await verifyFacebookToken(token, config, fetchImpl)).toEqual({
      ok: true,
      user,
    });

    const debugUrl = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(debugUrl.origin).toBe("https://graph.facebook.com");
    expect(debugUrl.pathname).toBe("/v18.0/debug_token");
    expect(debugUrl.searchParams.get("input_token")).toBe(token);
    expect(debugUrl.searchParams.get("access_token")).toBe(
      "12345|facebook-app-secret",
    );
    const meUrl = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(meUrl.origin).toBe("https://graph.facebook.com");
    expect(meUrl.pathname).toBe("/v18.0/me");
    expect(meUrl.searchParams.get("fields")).toBe("id,name,email");
    expect(meUrl.searchParams.get("access_token")).toBe(token);
    expect(meUrl.searchParams.get("appsecret_proof")).toBe(
      createHmac("sha256", config.appSecret).update(token).digest("hex"),
    );
  });

  it.each([
    ["another app", { is_valid: true, app_id: "other-app" }],
    ["expired or revoked", { is_valid: false, app_id: config.appId }],
    ["missing validity", { app_id: config.appId }],
  ])("rejects %s tokens without fetching a user", async (_label, data) => {
    const fetchImpl = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(response({ data }))
      .mockResolvedValueOnce(response(user));
    expect(await verifyFacebookToken(token, config, fetchImpl)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each(["debug_token", "me"])(
    "classifies Graph failures from %s",
    async (stage) => {
      for (const failure of [
        { status: 400, body: user, reason: "invalid" },
        {
          status: 200,
          body: {
            ...user,
            ...debugData,
            error: { message: `${token} ${config.appSecret} ${user.email}` },
          },
          reason: "invalid",
        },
        { status: 500, body: user, reason: "unavailable" },
        { status: 0, body: null, reason: "unavailable" },
      ]) {
        const fetchImpl = jest.fn<
          ReturnType<typeof fetch>,
          Parameters<typeof fetch>
        >();
        if (stage === "me")
          fetchImpl.mockResolvedValueOnce(response(debugData));
        if (failure.status === 0)
          fetchImpl.mockRejectedValueOnce(
            new Error(`${token} ${config.appSecret} ${user.email}`),
          );
        else
          fetchImpl.mockResolvedValueOnce(
            response(failure.body, failure.status),
          );
        fetchImpl.mockResolvedValueOnce(response(user));
        expect(await verifyFacebookToken(token, config, fetchImpl)).toEqual({
          ok: false,
          reason: failure.reason,
        });
        expect(fetchImpl).toHaveBeenCalledTimes(stage === "me" ? 2 : 1);
      }
    },
  );
  it.each([
    { appId: "", appSecret: config.appSecret },
    { appId: config.appId, appSecret: "" },
    {},
  ])(
    "requires both server credentials before contacting Graph (%j)",
    async (missingConfig) => {
      const fetchImpl = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValueOnce(response(debugData))
        .mockResolvedValueOnce(response(user));
      expect(
        await verifyFacebookToken(token, missingConfig, fetchImpl),
      ).toEqual({ ok: false, reason: "unavailable" });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
});
