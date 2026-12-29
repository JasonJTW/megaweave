"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { GoogleLogin } from "@react-oauth/google";
import { siGoogle } from "simple-icons";
import { Button, type ButtonProps } from "@/components/ui/button";
import { api } from "@/lib/api";
import { inAppBrowserName } from "@/utils/browserDetection";

type SignInProblem =
  "in_app_browser" | "google_button_missing" | "google_error";

//* These failures never reach the sign-in API, so the server only knows of them when told.
//* Returns the reference under which it logged this one; undefined when that failed too
async function reportProblem(
  problem: SignInProblem,
): Promise<string | undefined> {
  try {
    const { requestId } = await api<{ requestId?: string }>(
      "/api/signin/problem",
      {
        method: "POST",
        body: { problem },
        //* The user waits for this before seeing what went wrong
        signal: AbortSignal.timeout(3000),
      },
    );
    return requestId;
  } catch {
    return undefined;
  }
}

//* LINE opens a link with this parameter in the phone's own browser
function externalBrowserUrl(): string {
  const url = new URL(window.location.href);
  url.searchParams.set("openExternalBrowser", "1");
  return url.href;
}

interface GoogleSignInButtonProps extends Omit<
  ButtonProps,
  "onClick" | "onError"
> {
  /** The user signed in at Google; `credential` is the ID token for the API. */
  onCredential: (credential: string) => void;
  /** Google sign-in did not work; `message` is ready to show. */
  onError: (message: string) => void;
}

/**
 * Our own button in front of Google's, which can't be styled: a click is passed on to the hidden
 * one. Tells the user what to do where Google refuses to open: the browser built into another app.
 */
export function GoogleSignInButton({
  onCredential,
  onError,
  children,
  ...buttonProps
}: GoogleSignInButtonProps) {
  const t = useTranslations("Auth");
  const tErrors = useTranslations("Errors");
  const googleRef = useRef<HTMLDivElement>(null);
  const [refusedIn, setRefusedIn] = useState<string | null>(null);

  const fail = async (problem: SignInProblem, message: string) => {
    const requestId = await reportProblem(problem);
    onError(
      requestId ? tErrors("WITH_REQUEST_ID", { message, requestId }) : message,
    );
  };

  const handleClick = () => {
    const app = inAppBrowserName(navigator.userAgent);
    if (app) {
      setRefusedIn(app);
      void reportProblem("in_app_browser");
      return;
    }
    const google =
      googleRef.current?.querySelector<HTMLElement>('[role="button"]');
    if (google) google.click();
    //* Google's script did not load: blocked, offline, or not there yet
    else void fail("google_button_missing", t("googleUnavailable"));
  };

  return (
    <>
      <Button {...buttonProps} onClick={handleClick}>
        <svg
          role="img"
          viewBox="0 0 24 24"
          className="mr-2 h-5 w-5"
          fill="currentColor"
        >
          <path d={siGoogle.path} />
        </svg>
        {children}
      </Button>
      {refusedIn && (
        <div
          role="alert"
          className="rounded-2xl bg-primary-15 px-4 py-3 text-sm text-megaweave-forest-dark"
        >
          <p>{t("googleInApp", { app: refusedIn })}</p>
          {refusedIn === "LINE" ? (
            <a
              href={externalBrowserUrl()}
              className="mt-2 inline-block font-bold underline"
            >
              {t("openInBrowser")}
            </a>
          ) : (
            <p className="mt-2 font-bold">{t("openInBrowserHow")}</p>
          )}
        </div>
      )}
      <div className="hidden" ref={googleRef}>
        <GoogleLogin
          onSuccess={({ credential }) => {
            if (credential) onCredential(credential);
            else void fail("google_error", t("googleFailed"));
          }}
          onError={() => void fail("google_error", t("googleFailed"))}
        />
      </div>
    </>
  );
}
