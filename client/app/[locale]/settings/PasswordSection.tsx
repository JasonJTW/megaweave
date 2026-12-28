"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import type User from "@/app/types/user";
import { api } from "@/lib/api";

const PROVIDER_NAMES = { google: "Google", facebook: "Facebook" };

//* 設定密碼（#392）：第一次用 Google／Facebook 登入既有的 Email 帳號時，原本的密碼會停用，
//* 登入頁會帶使用者來這裡。server 只接受剛用 Google／Facebook 登入的 session，
//* 所以用 Email 登入時不顯示這一段
export default function PasswordSection({ user }: { user: User }) {
  const { provider, public_id } = user;
  const t = useTranslations("Settings.password");
  const wasRemoved = useSearchParams().get("passwordRemoved") === "1";
  const apiErrorMessage = useApiErrorMessage();
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);

  if (provider !== "google" && provider !== "facebook") return null;
  const name = PROVIDER_NAMES[provider];

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api("/api/me/password", {
        method: "PUT",
        // Refused when another tab has signed in to a different account since
        body: { password, public_id },
      });
      setPassword("");
      // Takes the notice away, on a reload too
      if (wasRemoved) {
        window.history.replaceState(null, "", window.location.pathname);
      }
      toast.success(t("saved"));
    } catch (error) {
      toast.error(apiErrorMessage(error, t("failed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      id="password"
      aria-labelledby="password-heading"
      className="mb-6 rounded-3xl bg-white p-6 shadow-sm sm:p-8"
    >
      <h2
        id="password-heading"
        className="mb-4 text-xl font-bold text-megaweave-forest-dark"
      >
        {t("title")}
      </h2>
      {wasRemoved && (
        <p role="status" className="mb-4 rounded-2xl bg-amber-50 p-4">
          {t("removed", { provider: name })}
        </p>
      )}
      <p className="mb-4 text-gray-700">{t("hint", { provider: name })}</p>
      <form onSubmit={save} className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <Label htmlFor="new-password">{t("label")}</Label>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            placeholder={t("placeholder")}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={saving}>
          {t("save")}
        </Button>
      </form>
    </section>
  );
}
