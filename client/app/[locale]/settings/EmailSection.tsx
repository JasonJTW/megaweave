"use client";

import { useTranslations } from "next-intl";
import type User from "@/app/types/user";
import VerificationMailButton from "@/app/components/VerificationMailButton";

//* 還沒驗證登入信箱時，從這裡寄驗證信；橫幅的提醒可以關掉，這裡一直都在（ADR 0017）
export default function EmailSection({ user }: { user: User }) {
  const t = useTranslations("VerifyEmail");
  if (!user.email_status || user.email_status === "verified") return null;

  return (
    <section
      id="email"
      aria-labelledby="email-heading"
      className="mb-6 rounded-3xl bg-white p-6 shadow-sm sm:p-8"
    >
      <h2
        id="email-heading"
        className="mb-4 text-xl font-bold text-megaweave-forest-dark"
      >
        {t("label")}
      </h2>
      <p className="mb-4 break-words text-gray-700">
        {t("notVerified", { email: user.email })}
      </p>
      <VerificationMailButton label={t("send")} />
    </section>
  );
}
