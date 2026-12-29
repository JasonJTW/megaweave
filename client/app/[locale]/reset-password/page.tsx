"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import toast from "react-hot-toast";
import NoticeCard, { noticeActionClass } from "@/app/components/NoticeCard";
import { useUser } from "@/app/contexts/UserContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { Link } from "@/i18n/navigation";
import { localizePath } from "@/i18n/routing";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/apiError";
import { takeResetToken } from "@/lib/resetToken";

//* 重設密碼信裡的連結（ADR 0018）。不必登入；設定後所有裝置都會登出，再用新密碼登入
export default function ResetPasswordPage() {
  const t = useTranslations("ResetPassword");
  const tPassword = useTranslations("Settings.password");
  const locale = useLocale();
  const apiErrorMessage = useApiErrorMessage();
  const { mutate } = useUser();
  // null: the address had none. Undefined until it was read, which only the browser can
  const [token, setToken] = useState<string | null>();
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<"saved" | "invalid">();

  useEffect(() => {
    const read = () => {
      setToken(takeResetToken() ?? null);
      setResult(undefined);
    };
    read();
    // A newer link opened in this tab changes only the fragment, which loads no page
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api("/api/password-reset", {
        method: "PUT",
        body: { token, password },
      });
      // This browser may have been signed in too: the answer clears its cookies, which would
      // turn it away from the sign-in page
      await mutate().catch(() => undefined);
      setResult("saved");
    } catch (error) {
      const code =
        error instanceof ApiError &&
        (error.body as { code?: string } | null)?.code;
      if (code === "RESET_LINK_INVALID") {
        setResult("invalid");
      } else {
        toast.error(apiErrorMessage(error, tPassword("failed")));
      }
    } finally {
      setSaving(false);
    }
  };

  if (result === "saved") {
    return (
      <NoticeCard title={t("savedTitle")}>
        <p className="mb-6 text-gray-700">{t("savedBody")}</p>
        {/* A page load, so nothing on it remembers who was signed in before */}
        <a href={localizePath(locale, "/signin")} className={noticeActionClass}>
          {t("signIn")}
        </a>
      </NoticeCard>
    );
  }

  if (token === null || result === "invalid") {
    return (
      <NoticeCard title={t("invalidTitle")}>
        <p className="mb-6 text-gray-700">{t("invalidBody")}</p>
        <Link href="/forgot-password" className={noticeActionClass}>
          {t("askAgain")}
        </Link>
      </NoticeCard>
    );
  }

  return (
    <NoticeCard title={t("newTitle")}>
      <p className="mb-6 text-gray-700">{t("newBody")}</p>
      <form onSubmit={save} className="space-y-4 text-left">
        <div className="space-y-2">
          <Label htmlFor="new-password">{tPassword("label")}</Label>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            placeholder={tPassword("placeholder")}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={saving || !token} className="w-full">
          {tPassword("save")}
        </Button>
      </form>
    </NoticeCard>
  );
}
