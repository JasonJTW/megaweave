import {
  ApiError,
  apiGet,
  apiPost,
  PRODUCTION_API_URL,
  PRODUCTION_CDN_URL,
  resolveBaseUrl,
  resolveCdnUrl,
  setAuthToken,
  setUnauthorizedHandler,
} from "@/lib/api";

type FakeResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

function respond(status: number, body?: unknown): FakeResponse {
  return {
    ok: status < 400,
    status,
    json: () =>
      body === undefined
        ? Promise.reject(new SyntaxError("Unexpected end of JSON input"))
        : Promise.resolve(body),
  };
}

const fetchMock = jest.fn<Promise<FakeResponse>, [string, RequestInit]>();
const onUnauthorized = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  onUnauthorized.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  setAuthToken(null);
  setUnauthorizedHandler(onUnauthorized);
});

function sentHeaders(call = 0) {
  return new Headers(fetchMock.mock.calls[call][1].headers);
}

describe("auth header", () => {
  it("sends the current token as a bearer header", async () => {
    setAuthToken("abc");
    fetchMock.mockResolvedValue(respond(200, { ok: true }));

    await apiGet("/api/currentUser");

    expect(fetchMock.mock.calls[0][0]).toBe("http://api.test/api/currentUser");
    expect(sentHeaders().get("Authorization")).toBe("Bearer abc");
  });

  it("sends no Authorization header when signed out", async () => {
    fetchMock.mockResolvedValue(respond(200, {}));

    await apiPost("/api/signin", { email: "a@b.c" });

    expect(sentHeaders().has("Authorization")).toBe(false);
    expect(sentHeaders().get("Content-Type")).toBe("application/json");
  });
});

describe("401 handling", () => {
  it("reports an expired session when the request carried the current token", async () => {
    setAuthToken("abc");
    fetchMock.mockResolvedValue(respond(401, { code: "UNAUTHENTICATED" }));

    await expect(apiGet("/api/currentUser")).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("treats a 401 without a token as a credential failure, not an expiry", async () => {
    fetchMock.mockResolvedValue(respond(401, { code: "INVALID_CREDENTIALS" }));

    await expect(apiPost("/api/signin", {})).rejects.toMatchObject({
      status: 401,
      code: "INVALID_CREDENTIALS",
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("ignores a late 401 for a token that has since been replaced", async () => {
    setAuthToken("old");
    let finish!: (response: FakeResponse) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));

    const stale = apiGet("/api/currentUser");
    setAuthToken("new"); // signed in again while the old request was in flight
    finish(respond(401, { code: "UNAUTHENTICATED" }));

    await expect(stale).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe("ApiError", () => {
  it("carries the server's error code", async () => {
    fetchMock.mockResolvedValue(
      respond(400, { code: "VALIDATION_FAILED", errorMessage: "internal" }),
    );

    await expect(apiGet("/x")).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_FAILED",
    });
  });

  it("has no code when the error body is not JSON", async () => {
    fetchMock.mockResolvedValue(respond(502));

    await expect(apiGet("/x")).rejects.toMatchObject({
      status: 502,
      code: undefined,
    });
  });
});

describe("resolveBaseUrl", () => {
  it("prefers EXPO_PUBLIC_API_URL and drops a trailing slash", () => {
    expect(
      resolveBaseUrl({
        configured: "https://staging.example.com/",
        appVariant: "production",
        metroHostUri: "192.168.3.117:8081",
        isDev: true,
      }),
    ).toBe("https://staging.example.com");
  });

  it("sends the production variant to the production API", () => {
    expect(resolveBaseUrl({ appVariant: "production", isDev: false })).toBe(
      PRODUCTION_API_URL,
    );
    expect(PRODUCTION_API_URL).toBe("https://api.megaweaving.net");
  });

  it("sends a dev build to the HTTP port on the Mac running Metro", () => {
    expect(
      resolveBaseUrl({
        appVariant: "development",
        metroHostUri: "192.168.3.117:8081",
        isDev: true,
      }),
    ).toBe("http://192.168.3.117:8450");
  });

  it("fails loudly when a non-production build has nowhere to go", () => {
    expect(() =>
      resolveBaseUrl({ appVariant: "development", isDev: false }),
    ).toThrow("EXPO_PUBLIC_API_URL is not set");
  });
});

describe("resolveCdnUrl", () => {
  it("prefers EXPO_PUBLIC_CDN_URL", () => {
    expect(
      resolveCdnUrl({
        configured: "https://cdn.example.com/",
        appVariant: "production",
        isDev: false,
      }),
    ).toBe("https://cdn.example.com");
  });

  it("loads production images from the production CDN", () => {
    expect(resolveCdnUrl({ appVariant: "production", isDev: false })).toBe(
      PRODUCTION_CDN_URL,
    );
    expect(PRODUCTION_CDN_URL).toBe("https://assets.megaweaving.net");
  });

  it("points a dev build at the dev S3 bucket on the Mac running Metro", () => {
    expect(
      resolveCdnUrl({
        appVariant: "development",
        metroHostUri: "192.168.3.117:8081",
        isDev: true,
      }),
    ).toBe("http://192.168.3.117:9000/megaweave-dev");
  });

  it("fails loudly when a non-production build has no image host", () => {
    expect(() =>
      resolveCdnUrl({ appVariant: "development", isDev: false }),
    ).toThrow("EXPO_PUBLIC_CDN_URL is not set");
  });
});
