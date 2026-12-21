"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import { Switch } from "@/components/ui/switch";
import { disablePush, enablePush, readPushState } from "@/lib/push";
import type { PushState } from "@/utils/pushState";
import PushCategories from "./PushCategories";

//* 這台裝置的推播開關與帳號的推播分類。目前只處理可開啟（available）與已開啟（enabled），其他狀態先不顯示
export default function PushSection() {
  const t = useTranslations("Settings.push");
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    readPushState().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  if (state !== "available" && state !== "enabled") return null;

  //* 不能在 enablePush 之前 await 任何東西：iOS 只接受點擊當下發出的權限請求
  const toggle = (on: boolean) => {
    setBusy(true);
    (on ? enablePush() : disablePush())
      .then(setState)
      .catch((error: unknown) => {
        console.error("Failed to change Push:", error);
        toast.error(t(on ? "enableFailed" : "disableFailed"));
        return readPushState().then(setState);
      })
      .finally(() => setBusy(false));
  };

  return (
    <section
      id="push"
      aria-labelledby="push-heading"
      className="mb-6 rounded-3xl bg-white p-6 shadow-sm sm:p-8"
    >
      <h2
        id="push-heading"
        className="mb-4 text-xl font-bold text-megaweave-forest-dark"
      >
        {t("title")}
      </h2>
      <div className="flex items-center justify-between gap-4">
        <label htmlFor="push-device" className="font-semibold text-gray-800">
          {t("deviceSwitch")}
        </label>
        <Switch
          id="push-device"
          checked={state === "enabled"}
          disabled={busy}
          onCheckedChange={toggle}
        />
      </div>
      <p className="mt-4 text-sm text-gray-500">{t("description")}</p>
      <PushCategories />
    </section>
  );
}
