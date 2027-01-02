import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  middleware,
  matchesRoute,
  matchesAnyRoute,
  getSafeReturnTo,
  normalizePathname,
  VALID_ROLES,
  PROTECTED_ROUTES,
  GUEST_ONLY_ROUTES,
  ADMIN_ROUTES,
  PUBLIC_ROUTES,
  config,
} from "../middleware";
import { splitLocalePrefix } from "../i18n/routing";
import { EN_PROMPT_DISMISSED_COOKIE } from "../i18n/languagePrompt";

function createMockRequest(
  url: string,
  options: {
    method?: string;
    cookies?: Record<string, string>;
    headers?: Record<string, string>;
  } = {},
): NextRequest {
  const headers = new Headers(options.headers);
  if (options.cookies) {
    const cookieHeader = Object.entries(options.cookies)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("; ");
    headers.set("cookie", cookieHeader);
  }

  return new NextRequest(new URL(url, "https://megaweave.test"), {
    method: options.method || "GET",
    headers,
  });
}

describe("Middleware Route Guard & Route Taxonomy", () => {
  describe("Taxonomy Constants and Role Validation", () => {
    it("defines valid user roles including user, admin, and contributor", () => {
      assert.ok(VALID_ROLES.has("user"));
      assert.ok(VALID_ROLES.has("admin"));
      assert.ok(VALID_ROLES.has("contributor"));
      assert.equal(VALID_ROLES.has("hacker"), false);
    });

    it("defines admin routes correctly", () => {
      assert.ok(ADMIN_ROUTES.includes("/admin"));
    });
  });

  describe("Path Normalization and Route Matching", () => {
    it("normalizes pathnames by removing trailing slashes except for root", () => {
      assert.equal(normalizePathname("/"), "/");
      assert.equal(normalizePathname("/messages/"), "/messages");
      assert.equal(normalizePathname("/user/profile/"), "/user/profile");
      assert.equal(normalizePathname(""), "/");
    });

    it("matches root '/' strictly", () => {
      assert.equal(matchesRoute("/", "/"), true);
      assert.equal(matchesRoute("/about", "/"), false);
      assert.equal(matchesRoute("/messages", "/"), false);
    });

    it("matches exact routes and subpaths without prefix bleeding", () => {
      assert.equal(matchesRoute("/messages", "/messages"), true);
      assert.equal(matchesRoute("/messages/123", "/messages"), true);
      assert.equal(matchesRoute("/messages/", "/messages"), true);
      assert.equal(matchesRoute("/messages-extra", "/messages"), false);
      assert.equal(matchesRoute("/message", "/messages"), false);
    });

    it("matches any route in list", () => {
      assert.equal(matchesAnyRoute("/messages", PROTECTED_ROUTES), true);
      assert.equal(matchesAnyRoute("/user/settings", PROTECTED_ROUTES), true);
      assert.equal(
        matchesAnyRoute("/delivery/ord-123", PROTECTED_ROUTES),
        true,
      );
      assert.equal(matchesAnyRoute("/signin", GUEST_ONLY_ROUTES), true);
      assert.equal(matchesAnyRoute("/signup", GUEST_ONLY_ROUTES), true);
      assert.equal(matchesAnyRoute("/about", PUBLIC_ROUTES), true);
    });
  });

  describe("getSafeReturnTo", () => {
    it("returns '/' for null, empty, or undefined returnTo", () => {
      assert.equal(getSafeReturnTo(null), "/");
      assert.equal(getSafeReturnTo(""), "/");
    });

    it("blocks open redirect attempts", () => {
      assert.equal(getSafeReturnTo("https://evil.com"), "/");
      assert.equal(getSafeReturnTo("http://evil.com"), "/");
      assert.equal(getSafeReturnTo("//evil.com"), "/");
      assert.equal(getSafeReturnTo("/\\evil.com"), "/");
      assert.equal(getSafeReturnTo("javascript:alert(1)"), "/");
    });

    for (const returnTo of [
      "/.//evil.com",
      "/%2e//evil.com",
      "/./\\evil.com",
      "/..//evil.com",
    ]) {
      it(`blocks ${returnTo}, which normalizes to //evil.com`, () => {
        assert.equal(getSafeReturnTo(returnTo), "/");
      });
    }

    it("blocks a value that parses to another origin", () => {
      // The URL parser drops the tab, leaving //evil.com/messages
      assert.equal(getSafeReturnTo("/\t/evil.com/messages"), "/");
    });

    it("keeps a signed-in user on the site when returnTo has dot segments", async () => {
      const response = await middleware(
        createMockRequest(
          `/signin?returnTo=${encodeURIComponent("/.//evil.com")}`,
          { cookies: { "session-id": "valid-session", "user-role": "user" } },
        ),
      );
      assert.equal(response.status, 307);
      assert.equal(response.headers.get("location"), "https://megaweave.test/");
    });

    it("prevents redirect loops back to auth pages", () => {
      assert.equal(getSafeReturnTo("/signin"), "/");
      assert.equal(getSafeReturnTo("/signin/"), "/");
      assert.equal(getSafeReturnTo("/signup"), "/");
    });

    it("allows safe relative paths with query parameters", () => {
      assert.equal(
        getSafeReturnTo("/messages?unread=true"),
        "/messages?unread=true",
      );
      assert.equal(getSafeReturnTo("/item/uuid-456"), "/item/uuid-456");
      assert.equal(getSafeReturnTo("/user"), "/user");
    });
  });

  describe("Unauthenticated Visitors", () => {
    it("allows access to public routes freely", async () => {
      const publicPaths = [
        "/",
        "/about",
        "/support",
        "/en/support",
        "/install",
        "/earthday",
        "/item/some-id",
        "/profile/user-uuid",
        "/Card",
        "/promote",
        "/tinder",
        "/members/4",
      ];

      for (const path of publicPaths) {
        const req = createMockRequest(path);
        const res = await middleware(req);
        assert.equal(res.status, 200, `Expected 200 for public route ${path}`);
        assert.equal(res.headers.get("location"), null);
      }
    });

    it("allows unauthenticated visitors to visit guest-only routes (/signin, /signup)", async () => {
      for (const path of ["/signin", "/signup"]) {
        const req = createMockRequest(path);
        const res = await middleware(req);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("location"), null);
      }
    });

    it("307-redirects unauthenticated visitors accessing protected routes with returnTo", async () => {
      const protectedPaths = [
        "/messages",
        "/messages/thread-1",
        "/user",
        "/history",
        "/posts",
        "/delivery/order-1",
        "/notifications",
        "/org-admin",
        "/org",
        "/org/items/new",
      ];

      for (const path of protectedPaths) {
        const req = createMockRequest(path);
        const res = await middleware(req);
        assert.equal(res.status, 307);
        const location = res.headers.get("location");
        assert.ok(location, `Expected location header for ${path}`);
        const expectedReturnTo = encodeURIComponent(path);
        assert.ok(
          location.includes(`/signin?returnTo=${expectedReturnTo}`),
          `Expected redirect to include returnTo=${expectedReturnTo}, got: ${location}`,
        );
      }
    });

    it("sends Settings visitors to localized sign-in and allows signed-in users", async () => {
      for (const [path, signIn] of [
        ["/settings?from=notifications", "/signin"],
        ["/en/settings?from=notifications", "/en/signin"],
        // The link in a verification email comes back after signing in
        ["/verify-email?token=abc", "/signin"],
      ]) {
        const guest = await middleware(createMockRequest(path));
        assert.equal(guest.status, 307);
        const location = new URL(guest.headers.get("location")!);
        assert.equal(location.pathname, signIn);
        assert.equal(location.searchParams.get("returnTo"), path);

        const signedIn = await middleware(
          createMockRequest(path, {
            cookies: { "session-id": "valid-session", "user-role": "user" },
          }),
        );
        assert.equal(signedIn.status, 200);
        assert.equal(signedIn.headers.get("location"), null);
      }
    });

    it("opens a password reset link whoever is signed in", async () => {
      for (const path of ["/forgot-password", "/en/reset-password"]) {
        for (const cookies of [
          undefined,
          { "session-id": "valid-session", "user-role": "user" },
        ]) {
          const res = await middleware(createMockRequest(path, { cookies }));
          assert.equal(res.status, 200);
          assert.equal(res.headers.get("location"), null);
        }
      }
    });

    it("preserves query parameters in returnTo when redirecting", async () => {
      const req = createMockRequest("/messages?page=2&filter=unread");
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      const expectedReturnTo = encodeURIComponent(
        "/messages?page=2&filter=unread",
      );
      assert.ok(location?.includes(`/signin?returnTo=${expectedReturnTo}`));
    });

    it("redirects unauthenticated visitors trying to access /admin", async () => {
      const req = createMockRequest("/admin/dashboard");
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      const expectedReturnTo = encodeURIComponent("/admin/dashboard");
      assert.ok(location?.includes(`/signin?returnTo=${expectedReturnTo}`));
    });
  });

  describe("Authenticated Users", () => {
    it("allows 'user' role to access protected routes (fixes legacy /earthday bug)", async () => {
      const req = createMockRequest("/messages", {
        cookies: {
          "session-id": "valid-session",
          "user-role": "user",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
    });

    it("lets a signed-in 'user' open the Org Admin back office (the server checks org_role)", async () => {
      const req = createMockRequest("/org-admin", {
        cookies: {
          "session-id": "valid-session",
          "user-role": "user",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
    });

    it("allows 'admin' and 'contributor' roles to access protected routes", async () => {
      for (const role of ["admin", "contributor"]) {
        const req = createMockRequest("/delivery/order-99", {
          cookies: {
            "session-id": "valid-session",
            "user-role": role,
          },
        });
        const res = await middleware(req);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("location"), null);
      }
    });

    it("redirects authenticated user on /signin to returnTo destination", async () => {
      const req = createMockRequest(
        "/signin?returnTo=%2Fmessages%3Fthread%3D1",
        {
          cookies: {
            "session-id": "valid-session",
            "user-role": "user",
          },
        },
      );
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      assert.ok(location?.endsWith("/messages?thread=1"));
    });

    it("redirects authenticated user on /signup without returnTo to '/'", async () => {
      const req = createMockRequest("/signup", {
        cookies: {
          "session-id": "valid-session",
          "user-role": "user",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      assert.equal(new URL(location!).pathname, "/");
    });

    it("allows 'admin' role to access /admin routes", async () => {
      const req = createMockRequest("/admin", {
        cookies: {
          "session-id": "valid-session",
          "user-role": "admin",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
    });

    it("redirects non-admin authenticated users away from /admin to '/'", async () => {
      const req = createMockRequest("/admin", {
        cookies: {
          "session-id": "valid-session",
          "user-role": "user",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      assert.equal(new URL(location!).pathname, "/");
    });
  });

  describe("Security: Cookie Role Tampering", () => {
    it("blocks request with tampered/invalid role even if session-id exists", async () => {
      const req = createMockRequest("/user", {
        cookies: {
          "session-id": "valid-session",
          "user-role": "superadmin_hacked",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      assert.ok(location?.includes("/signin?returnTo=%2Fuser"));
    });

    it("blocks request with role but missing session-id", async () => {
      const req = createMockRequest("/user", {
        cookies: {
          "user-role": "admin",
        },
      });
      const res = await middleware(req);
      assert.equal(res.status, 307);
      const location = res.headers.get("location");
      assert.ok(location?.includes("/signin?returnTo=%2Fuser"));
    });
  });

  describe("Non-GET / Background Requests", () => {
    it("passes non-GET/HEAD methods through without redirection", async () => {
      const req = createMockRequest("/messages", { method: "POST" });
      const res = await middleware(req);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
    });
  });

  describe("Locale Routing", () => {
    const authedUser = { "session-id": "valid-session", "user-role": "user" };

    it("splits the locale prefix from the pathname", () => {
      assert.deepEqual(splitLocalePrefix("/"), {
        locale: "zh-TW",
        pathname: "/",
      });
      assert.deepEqual(splitLocalePrefix("/messages/1"), {
        locale: "zh-TW",
        pathname: "/messages/1",
      });
      assert.deepEqual(splitLocalePrefix("/en"), {
        locale: "en",
        pathname: "/",
      });
      assert.deepEqual(splitLocalePrefix("/en/messages"), {
        locale: "en",
        pathname: "/messages",
      });
      assert.deepEqual(splitLocalePrefix("/zh-TW/user"), {
        locale: "zh-TW",
        pathname: "/user",
      });
      assert.deepEqual(splitLocalePrefix("/english"), {
        locale: "zh-TW",
        pathname: "/english",
      });
    });

    it("rewrites unprefixed pages to the default locale without redirecting", async () => {
      const res = await middleware(createMockRequest("/about"));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
      const rewrite = res.headers.get("x-middleware-rewrite");
      assert.ok(rewrite && new URL(rewrite).pathname === "/zh-TW/about");
    });

    it("serves /en pages without redirecting", async () => {
      for (const path of ["/en", "/en/about", "/en/item/some-id"]) {
        const res = await middleware(createMockRequest(path));
        assert.equal(res.status, 200, `Expected 200 for ${path}`);
        assert.equal(res.headers.get("location"), null);
      }
    });

    it("does not redirect / for an English Accept-Language", async () => {
      const res = await middleware(
        createMockRequest("/", {
          headers: { "accept-language": "en-US,en;q=0.9" },
        }),
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
    });

    it("never redirects on the dismissed English prompt cookie", async () => {
      for (const path of ["/", "/about", "/en", "/en/about"]) {
        const res = await middleware(
          createMockRequest(path, {
            headers: { "accept-language": "en-US,en;q=0.9" },
            cookies: { [EN_PROMPT_DISMISSED_COOKIE]: "1" },
          }),
        );
        assert.equal(res.status, 200, path);
        assert.equal(res.headers.get("location"), null, path);
      }
    });

    it("redirects the redundant /zh-TW prefix to the unprefixed URL", async () => {
      const res = await middleware(createMockRequest("/zh-TW/about?x=1"));
      assert.ok([307, 308].includes(res.status));
      const location = new URL(res.headers.get("location")!);
      assert.equal(`${location.pathname}${location.search}`, "/about?x=1");
    });

    it("guards prefixed protected routes and keeps the locale on sign-in", async () => {
      const res = await middleware(createMockRequest("/en/messages?page=2"));
      assert.equal(res.status, 307);
      const location = new URL(res.headers.get("location")!);
      assert.equal(location.pathname, "/en/signin");
      assert.equal(
        location.searchParams.get("returnTo"),
        "/en/messages?page=2",
      );
    });

    it("lets authenticated users into prefixed protected routes", async () => {
      const res = await middleware(
        createMockRequest("/en/messages", { cookies: authedUser }),
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("location"), null);
    });

    it("guards prefixed admin routes", async () => {
      const guest = await middleware(createMockRequest("/en/admin"));
      const guestLocation = new URL(guest.headers.get("location")!);
      assert.equal(guestLocation.pathname, "/en/signin");
      assert.equal(guestLocation.searchParams.get("returnTo"), "/en/admin");

      const user = await middleware(
        createMockRequest("/en/admin", { cookies: authedUser }),
      );
      assert.equal(user.status, 307);
      assert.equal(new URL(user.headers.get("location")!).pathname, "/en");
    });

    it("sends authenticated users on /en/signin back to returnTo or the English home", async () => {
      const withReturnTo = await middleware(
        createMockRequest("/en/signin?returnTo=%2Fen%2Fmessages", {
          cookies: authedUser,
        }),
      );
      assert.equal(
        new URL(withReturnTo.headers.get("location")!).pathname,
        "/en/messages",
      );

      const withoutReturnTo = await middleware(
        createMockRequest("/en/signup", { cookies: authedUser }),
      );
      assert.equal(
        new URL(withoutReturnTo.headers.get("location")!).pathname,
        "/en",
      );
    });

    it("rejects prefixed auth pages as returnTo", () => {
      assert.equal(getSafeReturnTo("/en/signin"), "/");
      assert.equal(getSafeReturnTo("/en/signup?x=1", "/en"), "/en");
      assert.equal(getSafeReturnTo("/en/messages"), "/en/messages");
    });
  });
});

describe("middleware matcher", () => {
  //* Next 以 path-to-regexp 解析 matcher；這裡的 pattern 只用了 regex 語法，可直接當 RegExp 比對
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it("skips static files in public/, including .ico icons other than favicon.ico", () => {
    for (const path of [
      "/favicon.ico",
      "/favicon2.ico",
      "/favicon-32x32.png",
      "/manifest.json",
      // The Push service worker: a locale rewrite would 404 it and no Push would arrive
      "/sw.js",
      "/robots.txt",
      "/sitemap.xml",
      "/sitemap/0.xml",
    ]) {
      assert.equal(matcher.test(path), false, path);
    }
  });

  it("still runs on pages", () => {
    for (const path of ["/", "/user", "/en/user", "/org-admin"]) {
      assert.equal(matcher.test(path), true, path);
    }
  });
});
