import { randomUUID } from "crypto";
import {
  request as playwrightRequest,
  type APIRequestContext,
} from "@playwright/test";
import { API_URL } from "./auth";
import { expect, test } from "./base";

export interface Account {
  name: string;
  email: string;
  password: string;
  publicId: string;
  /** Requests as this account; dispose of it when the spec is done. */
  api: APIRequestContext;
}

/**
 * The path of the link to `page` in the newest email to `email` that has one, once `count` of
 * them were sent.
 */
export async function emailedPath(
  email: string,
  page: "verify-email" | "reset-password",
  count = 1,
): Promise<string> {
  const link = new RegExp(`href="https?://[^/"]+(/[^"]*${page}[^"]*)"`);
  let paths: string[] = [];
  await expect
    .poll(
      async () => {
        // The Resend stand-in keeps what the worker sent (server/src/e2e/mockResend.ts)
        const res = await fetch(
          `${process.env.E2E_MAIL_URL}/emails?to=${encodeURIComponent(email)}`,
        );
        const emails = (await res.json()) as { html: string }[];
        paths = emails.flatMap(({ html }) => link.exec(html)?.[1] ?? []);
        return paths.length;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThanOrEqual(count);
  return paths.at(-1)!;
}

/** A new account that has not verified its email, so it can't post, comment, message or weave. */
export async function signUpUnverified(prefix: string): Promise<Account> {
  // A remote target sends real emails, which a spec can't read
  test.skip(!process.env.E2E_MAIL_URL, "No mailbox to read the email from");
  const name = `${prefix}-${randomUUID().slice(0, 8)}`;
  const email = `${name}@megaweave.test`;
  const password = "e2e-password-123";
  const api = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
  const res = await api.post(`${API_URL}/api/signup`, {
    data: { username: name, email, password },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { user } = await res.json();
  return { name, email, password, publicId: user.public_id, api };
}

/** A new account that opened the link in its email. */
export async function signUp(prefix: string): Promise<Account> {
  const account = await signUpUnverified(prefix);
  const link = new URL(
    await emailedPath(account.email, "verify-email"),
    "https://localhost",
  );
  const res = await account.api.put(`${API_URL}/api/me/email-verification`, {
    data: { token: link.searchParams.get("token") },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return account;
}
