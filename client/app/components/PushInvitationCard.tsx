"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { BellRing } from "lucide-react";
import toast from "react-hot-toast";
import { Link } from "@/i18n/navigation";
import { enablePush, onPushStateChange } from "@/lib/push";
import {
  closePushInvitation,
  dismissPushInvitation,
  onPushInvitation,
  type PushInvitation,
} from "@/lib/pushInvitation";

//* 開啟推播的一次性邀請卡（lib/pushInvitation 決定何時出現）；放在聊天視窗之上
export default function PushInvitationCard() {
  const t = useTranslations("PushInvitation");
  const [invitation, setInvitation] = useState<PushInvitation | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => onPushInvitation(setInvitation), []);
  //* 在別處（Settings）開了推播或被拒絕：邀請就沒意義了
  useEffect(
    () =>
      onPushStateChange((state) => {
        if (state === "available" || state === "needs-install") return;
        closePushInvitation();
        setInvitation(null);
      }),
    [],
  );

  if (!invitation) return null;

  //* 不能在 enablePush 之前 await 任何東西：iOS 只接受點擊當下發出的權限請求
  const enable = () => {
    closePushInvitation();
    setBusy(true);
    enablePush()
      .then((state) => {
        if (state === "enabled") toast.success(t("enabled"));
        setInvitation(null);
      })
      .catch((error: unknown) => {
        console.error("Failed to turn on Push:", error);
        toast.error(t("enableFailed"));
      })
      .finally(() => setBusy(false));
  };

  const later = () => {
    dismissPushInvitation();
    setInvitation(null);
  };

  return (
    <aside
      aria-labelledby="push-invitation-title"
      className="fixed inset-x-4 top-4 z-[110] mx-auto max-w-md rounded-2xl bg-white p-4 font-ddin text-megaweave-forest-dark shadow-lg ring-1 ring-primary/20"
    >
      <div className="flex items-start gap-3">
        <BellRing
          aria-hidden
          className="mt-0.5 h-5 w-5 shrink-0 text-primary"
        />
        <div className="flex-1">
          <h2 id="push-invitation-title" className="font-bold">
            {t("title")}
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            {t(invitation === "enable" ? "enableBody" : "installBody")}
          </p>
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2 text-sm">
        <button
          type="button"
          onClick={later}
          className="rounded-full px-3 py-1.5 font-semibold text-gray-600 transition-colors hover:bg-gray-100"
        >
          {t("later")}
        </button>
        {invitation === "enable" ? (
          <button
            type="button"
            onClick={enable}
            disabled={busy}
            className="rounded-full bg-primary px-3 py-1.5 font-semibold text-white transition-colors hover:bg-primary/90 disabled:opacity-60"
          >
            {t("enable")}
          </button>
        ) : (
          <Link
            href="/install"
            onClick={() => {
              closePushInvitation();
              setInvitation(null);
            }}
            className="rounded-full bg-primary px-3 py-1.5 font-semibold text-white transition-colors hover:bg-primary/90"
          >
            {t("install")}
          </Link>
        )}
      </div>
    </aside>
  );
}
