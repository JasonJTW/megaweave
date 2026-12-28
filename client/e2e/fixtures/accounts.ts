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
  publicId: string;
  /** Requests as this account; dispose of it when the spec is done. */
  api: APIRequestContext;
}

/** The path of the link in the newest verification email to `email`, once it was sent. */
export async function verificationPath(email: string): Promise<string> {
  let path: string | undefined;
  await expect
    .poll(
      async () => {
        // The Resend stand-in keeps what the worker sent (server/src/e2e/mockResend.ts)
        const res = await fetch(
          `${process.env.E2E_MAIL_URL}/emails?to=${encodeURIComponent(email)}`,
        );
        const emails = (await res.json()) as { html: string }[];
        path = emails
          .at(-1)
          ?.html.match(
            /href="https?:\/\/[^/"]+(\/[^"]*verify-email[^"]*)"/,
          )?.[1];
        return path;
      },
      { timeout: 15_000 },
    )
    .toBeTruthy();
  return path!;
}

/** A new account that has not verified its email, so it can't post, comment, message or weave. */
export async function signUpUnverified(prefix: string): Promise<Account> {
  // A remote target sends real emails, which a spec can't read
  test.skip(!process.env.E2E_MAIL_URL, "No mailbox to read the email from");
  const name = `${prefix}-${randomUUID().slice(0, 8)}`;
  const email = `${name}@megaweave.test`;
  const api = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
  const res = await api.post(`${API_URL}/api/signup`, {
    data: { username: name, email, password: "e2e-password-123" },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return { name, email, publicId: (await res.json()).user.public_id, api };
}

/** A new account that opened the link in its email. */
export async function signUp(prefix: string): Promise<Account> {
  const account = await signUpUnverified(prefix);
  const link = new URL(
    await verificationPath(account.email),
    "https://localhost",
  );
  const res = await account.api.put(`${API_URL}/api/me/email-verification`, {
    data: { token: link.searchParams.get("token") },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return account;
}
