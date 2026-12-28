"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { MailCheck } from "lucide-react";
import toast from "react-hot-toast";
import { useUser } from "@/app/contexts/UserContext";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { api } from "@/lib/api";

const DISMISSED_KEY = "megaweave_verify_email_dismissed";

// Storage can be blocked: the reminder then stays away until the next page load only
function readDismissal(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function saveDismissal(publicId: string) {
  try {
    localStorage.setItem(DISMISSED_KEY, publicId);
  } catch {
    // Nothing to do: dismissedBy hides it on this page
  }
}

//* 請使用者驗證信箱（ADR 0017）。新帳號驗證前不能貼文、留言、傳訊息、交織，所以提示一直在；
//* 規則之前就有的帳號只是提醒，可以關掉
export default function VerifyEmailBanner() {
  const t = useTranslations("VerifyEmail");
  const apiErrorMessage = useApiErrorMessage();
  const { user } = useUser();
  const [busy, setBusy] = useState(false);
  // The account that dismissed the reminder on this device; unknown until read
  const [dismissedBy, setDismissedBy] = useState<string | null>();
  useEffect(() => setDismissedBy(readDismissal()), []);

  const isRestricted = user?.email_status === "restricted";
  const isReminded =
    user?.email_status === "unverified" &&
    dismissedBy !== undefined &&
    dismissedBy !== user.public_id;
  if (!user || !(isRestricted || isReminded)) return null;

  const sendAgain = async () => {
    setBusy(true);
    try {
      await api("/api/me/email-verification", { method: "POST" });
      toast.success(t("sent", { email: user.email }));
    } catch (error) {
      toast.error(apiErrorMessage(error, t("sendFailed")));
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    saveDismissal(user.public_id);
    setDismissedBy(user.public_id);
  };

  return (
    <aside
      aria-label={t("label")}
      className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 bg-amber-50 px-4 py-3 font-ddin text-sm text-megaweave-forest-dark"
    >
      <p className="flex min-w-0 items-start gap-2">
        <MailCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">
          {t(isRestricted ? "restricted" : "reminder", { email: user.email })}
        </span>
      </p>
      <div className="flex gap-2">
        {!isRestricted && (
          <button
            type="button"
            onClick={dismiss}
            className="rounded-full px-3 py-1.5 font-semibold transition-colors hover:bg-amber-100"
          >
            {t("later")}
          </button>
        )}
        <button
          type="button"
          onClick={sendAgain}
          disabled={busy}
          className="rounded-full bg-primary px-3 py-1.5 font-semibold text-white transition-colors hover:bg-primary/90 disabled:opacity-60"
        >
          {t(isRestricted ? "sendAgain" : "send")}
        </button>
      </div>
    </aside>
  );
}
