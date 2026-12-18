"use client";

import { Link, useRouter } from "@/i18n/navigation";
import { useEffect } from "react";
import { Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import NotificationList from "@/app/components/Notification";
import toast from "react-hot-toast";
import { useUser } from "@/app/contexts/UserContext";
import { signinUrlForCurrentPage } from "@/lib/returnTo";

export default function NotificationsPage() {
  const { user, loading } = useUser();
  const router = useRouter();
  const t = useTranslations("Notifications");
  const tSettings = useTranslations("Settings");

  // Redirect to signin if user is not authenticated after loading
  useEffect(() => {
    if (!loading && !user) {
      toast.error(t("signInToView"));
      router.push(signinUrlForCurrentPage());
    }
  }, [loading, user, router, t]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-megaweave-cream px-4 pb-12 pt-24">
        <div className="flex animate-pulse flex-col items-center">
          <div className="mb-4 h-12 w-12 animate-spin rounded-full border-4 border-megaweave-forest border-t-transparent"></div>
          <p className="font-medium text-megaweave-forest">{t("loading")}</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <>
      <div className="inset-0 bg-[#f5f4f3]" />
      <div className="min-h-screen px-4 pb-12 pt-8 font-ddin">
        <div className="mx-auto max-w-7xl">
          <div className="relative mb-10 px-12 text-center">
            <h1 className="type-h4 mb-3 text-megaweave-forest-dark">
              {t("title")}
            </h1>
            <Link
              href="/settings"
              aria-label={tSettings("title")}
              title={tSettings("title")}
              className="absolute right-0 top-0 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white text-megaweave-forest-dark shadow-sm transition hover:bg-primary-30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Settings aria-hidden className="h-5 w-5" />
            </Link>
          </div>

          <div className="w-full">
            <NotificationList />
          </div>
        </div>
      </div>
    </>
  );
}
