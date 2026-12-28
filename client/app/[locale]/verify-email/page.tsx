"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import NoticeCard, { noticeActionClass } from "@/app/components/NoticeCard";
import { Link } from "@/i18n/navigation";
import { localizePath } from "@/i18n/routing";
import { useUser } from "@/app/contexts/UserContext";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/apiError";
import { signinUrlForCurrentPage } from "@/lib/returnTo";

//* 驗證信裡的連結（ADR 0017）。middleware 先要求登入：只有登入該帳號的人打開才算數
function VerifyEmail() {
  const t = useTranslations("VerifyEmail");
  const locale = useLocale();
  const apiErrorMessage = useApiErrorMessage();
  const { mutate } = useUser();
  const token = useSearchParams().get("token") ?? "";
  const [result, setResult] = useState<"verified" | { error: unknown }>();

  useEffect(() => {
    api("/api/me/email-verification", { method: "PUT", body: { token } })
      .then(() => {
        setResult("verified");
        return mutate(); // Takes the banner away
      })
      .catch((error: unknown) => {
        // The middleware only sees the cookies. Their session has ended; the 401 cleared them
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace(
            localizePath(locale, signinUrlForCurrentPage()),
          );
          return;
        }
        setResult({ error });
      });
  }, [token, mutate, locale]);

  if (!result) return <NoticeCard title={t("verifying")} />;
  const isVerified = result === "verified";
  return (
    <NoticeCard title={isVerified ? t("verifiedTitle") : t("failedTitle")}>
      <p className="mb-6 text-gray-700">
        {isVerified
          ? t("verifiedBody")
          : apiErrorMessage(result.error, t("failedBody"))}
      </p>
      <Link href="/" className={noticeActionClass}>
        {t("home")}
      </Link>
    </NoticeCard>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmail />
    </Suspense>
  );
}
