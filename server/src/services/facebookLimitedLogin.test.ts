import { createSign, generateKeyPairSync, type KeyObject } from "crypto";
import { verifyFacebookLimitedToken } from "./facebookAuth";

const appId = "12345";
const now = () => Math.floor(Date.now() / 1000);
const facebookKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const claims = {
  iss: "https://www.facebook.com",
  aud: appId,
  sub: "facebook-user-id",
  name: "Facebook User",
  email: "facebook@example.com",
};

const base64url = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url");
function sign(
  payload: Record<string, unknown>,
  { key = facebookKey.privateKey, kid = "facebook-kid" } = {},
) {
  const signed = `${base64url(JSON.stringify({ alg: "RS256", kid }))}.${base64url(
    JSON.stringify({ iat: now(), exp: now() + 3600, ...payload }),
  )}`;
  const signature = createSign("RSA-SHA256").update(signed).sign(key);
  return `${signed}.${base64url(signature)}`;
}
const jwks = (publicKey: KeyObject = facebookKey.publicKey) => ({
  keys: [
    {
      ...publicKey.export({ format: "jwk" }),
      kid: "facebook-kid",
      alg: "RS256",
      use: "sig",
    },
  ],
});
const jwksFetch = (body: unknown = jwks(), status = 200) =>
  jest
    .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe("verifyFacebookLimitedToken", () => {
  let logs: jest.SpyInstance[];
  const token = sign(claims);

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
    expect(output).not.toContain(token);
    expect(output).not.toContain(claims.email);
  });

  it("returns the user of a token Facebook signed for this app", async () => {
    const fetchImpl = jwksFetch();

    expect(
      await verifyFacebookLimitedToken(token, { appId }, fetchImpl),
    ).toEqual({
      ok: true,
      user: {
        id: claims.sub,
        name: claims.name,
        email: claims.email,
      },
    });
    expect(String(fetchImpl.mock.calls[0][0])).toBe(
      "https://www.facebook.com/.well-known/oauth/openid/jwks/",
    );
  });

  it("keeps a token without the email permission valid, without an email", async () => {
    const { email: _email, ...withoutEmail } = claims;

    expect(
      await verifyFacebookLimitedToken(
        sign(withoutEmail),
        { appId },
        jwksFetch(),
      ),
    ).toEqual({
      ok: true,
      user: { id: claims.sub, name: claims.name, email: undefined },
    });
  });

  it("accepts a token that lives 90 days, as Facebook's do", async () => {
    const days90 = 90 * 24 * 60 * 60;
    expect(
      await verifyFacebookLimitedToken(
        sign({ ...claims, iat: now(), exp: now() + days90 }),
        { appId },
        jwksFetch(),
      ),
    ).toMatchObject({ ok: true });
  });

  it.each([
    ["another app's token", sign({ ...claims, aud: "other-app" })],
    ["another issuer", sign({ ...claims, iss: "https://evil.example" })],
    [
      "an expired token",
      sign({ ...claims, iat: now() - 7200, exp: now() - 3600 }),
    ],
    [
      "a token signed by another key",
      sign(claims, { key: otherKey.privateKey }),
    ],
    [
      "a still valid token issued long before the sign-in",
      sign({ ...claims, iat: now() - 3600, exp: now() + 3600 }),
    ],
    ["an unknown key id", sign(claims, { kid: "rotated-away" })],
    ["a token without a subject", sign({ ...claims, sub: undefined })],
    ["a malformed token", "not-a-jwt"],
  ])("rejects %s", async (_label, badToken) => {
    expect(
      await verifyFacebookLimitedToken(badToken, { appId }, jwksFetch()),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it.each([
    ["Facebook's keys fail to load", jwksFetch({}, 500)],
    ["the key set is malformed", jwksFetch({ keys: "nope" })],
    [
      "Facebook is unreachable",
      jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockRejectedValue(new Error(token)),
    ],
  ])("is unavailable when %s", async (_label, fetchImpl) => {
    expect(
      await verifyFacebookLimitedToken(token, { appId }, fetchImpl),
    ).toEqual({ ok: false, reason: "unavailable" });
  });

  it("is unavailable without the app id, before contacting Facebook", async () => {
    const fetchImpl = jwksFetch();

    expect(await verifyFacebookLimitedToken(token, {}, fetchImpl)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
