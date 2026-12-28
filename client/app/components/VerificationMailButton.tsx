"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import { useUser } from "@/app/contexts/UserContext";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { api } from "@/lib/api";

/** Emails the signed-in user a link that verifies their address (ADR 0017). */
export default function VerificationMailButton({ label }: { label: string }) {
  const t = useTranslations("VerifyEmail");
  const apiErrorMessage = useApiErrorMessage();
  const { user, mutate } = useUser();
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const { sent } = await api<{ sent: boolean }>(
        "/api/me/email-verification",
        { method: "POST" },
      );
      // Not sent: verified meanwhile, in another tab or on another device
      if (sent) toast.success(t("sent", { email: user?.email ?? "" }));
      else await mutate();
    } catch (error) {
      toast.error(apiErrorMessage(error, t("sendFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={send}
      disabled={busy}
      className="rounded-full bg-primary px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-primary/90 disabled:opacity-60"
    >
      {label}
    </button>
  );
}
