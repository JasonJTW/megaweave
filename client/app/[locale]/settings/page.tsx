"use client";

import { Suspense, useEffect } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { useUser } from "@/app/contexts/UserContext";
import LanguageSwitcher from "@/app/components/LanguageSwitcher";
import EmailSection from "./EmailSection";
import PasswordSection from "./PasswordSection";
import PushSection from "./PushSection";
import { signinUrlForCurrentPage } from "@/lib/returnTo";

export default function SettingsPage() {
  const { user, loading } = useUser();
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("Settings");
  const tLanguage = useTranslations("LanguageSwitcher");

  useEffect(() => {
    if (!loading && !user) {
      router.replace(signinUrlForCurrentPage());
    }
  }, [loading, user, router]);

  if (loading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center px-4 text-megaweave-forest"
        role="status"
      >
        {t("loading")}
      </div>
    );
  }

  if (!user) return null;

  return (
    <main className="min-h-screen bg-[#f5f4f3] px-4 pb-16 pt-8 font-ddin">
      <div className="mx-auto max-w-2xl">
        <h1 className="type-h4 mb-8 text-megaweave-forest-dark">
          {t("title")}
        </h1>
        <EmailSection user={user} />
        <Suspense>
          {/* A form of its own for each account */}
          <PasswordSection key={user.public_id} user={user} />
        </Suspense>
        <PushSection />
        <section
          id="language"
          aria-labelledby="language-heading"
          className="rounded-3xl bg-white p-6 shadow-sm sm:p-8"
        >
          <h2
            id="language-heading"
            className="mb-4 text-xl font-bold text-megaweave-forest-dark"
          >
            {t("language")}
          </h2>
          <p className="mb-4 text-gray-700">
            {t("currentLanguage", { language: tLanguage(locale) })}
          </p>
          <LanguageSwitcher className="rounded-full bg-primary px-5 py-2.5 font-semibold text-white transition hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
          <p className="mt-4 text-sm text-gray-500">
            {t("notificationLanguageNote")}
          </p>
        </section>
      </div>
    </main>
  );
}
