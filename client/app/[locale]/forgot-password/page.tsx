"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import NoticeCard from "@/app/components/NoticeCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";

//* 忘記密碼（ADR 0018）：寄重設連結。不論這個信箱有沒有帳號，畫面都一樣
export default function ForgotPasswordPage() {
  const t = useTranslations("ResetPassword");
  const tAuth = useTranslations("Auth");
  const apiErrorMessage = useApiErrorMessage();
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string>();
  const [sending, setSending] = useState(false);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      await api("/api/password-reset", { method: "POST", body: { email } });
      setSentTo(email);
    } catch (error) {
      toast.error(apiErrorMessage(error, t("sendFailed")));
    } finally {
      setSending(false);
    }
  };

  return (
    <NoticeCard title={sentTo ? t("sentTitle") : t("forgotTitle")}>
      <p className="mb-6 break-words text-gray-700">
        {sentTo ? t("sentBody", { email: sentTo }) : t("forgotBody")}
      </p>
      <form onSubmit={send} className="mb-6 space-y-4 text-left">
        <div className="space-y-2">
          <Label htmlFor="email">{tAuth("email")}</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            placeholder={tAuth("emailPlaceholder")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={sending} className="w-full">
          {sentTo ? t("sendAgain") : t("send")}
        </Button>
      </form>
      <Link href="/signin" className="font-semibold underline">
        {t("backToSignIn")}
      </Link>
    </NoticeCard>
  );
}
