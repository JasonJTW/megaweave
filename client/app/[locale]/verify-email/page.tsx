"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useUser } from "@/app/contexts/UserContext";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { api } from "@/lib/api";

//* 驗證信裡的連結（ADR 0017）。middleware 先要求登入：只有登入該帳號的人打開才算數
function VerifyEmail() {
  const t = useTranslations("VerifyEmail");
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
      .catch((error: unknown) => setResult({ error }));
  }, [token, mutate]);

  return (
    <main className="flex min-h-[70vh] items-center justify-center px-4 font-ddin">
      <div
        role="status"
        className="w-full max-w-md rounded-3xl bg-white p-8 text-center text-megaweave-forest-dark shadow-sm"
      >
        <h1 className="mb-3 text-2xl font-bold">
          {!result && t("verifying")}
          {result === "verified" && t("verifiedTitle")}
          {result && result !== "verified" && t("failedTitle")}
        </h1>
        {result && (
          <>
            <p className="mb-6 text-gray-700">
              {result === "verified"
                ? t("verifiedBody")
                : apiErrorMessage(result.error, t("failedBody"))}
            </p>
            <Link
              href="/"
              className="inline-block rounded-full bg-primary px-5 py-2.5 font-semibold text-white transition hover:bg-primary/90"
            >
              {t("home")}
            </Link>
          </>
        )}
      </div>
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmail />
    </Suspense>
  );
}
