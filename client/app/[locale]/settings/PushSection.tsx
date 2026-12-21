"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import { Switch } from "@/components/ui/switch";
import { Link } from "@/i18n/navigation";
import {
  disablePush,
  enablePush,
  isIOS,
  onPushStateChange,
  readPushState,
  sendTestPush,
} from "@/lib/push";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import type { PushState } from "@/utils/pushState";
import PushCategories from "./PushCategories";

//* 這台裝置的推播開關與帳號的推播分類。不能直接開啟的裝置看到對應的說明：
//* - needs-install：iPhone/iPad 的 Safari 分頁，改成加入主畫面的說明卡
//* - denied：開關停用，附重新允許通知的步驟（iOS 與一般瀏覽器各一種）
//* - unsupported：瀏覽器不支援推播；unconfigured（server 沒設定推播）整段不顯示
//* 推播分類屬於帳號，每種狀態都能先設定好
//* 開啟時可傳一則測試推播到這台裝置（不寫入通知中心、不看推播分類），點開回到設定頁
export default function PushSection() {
  const t = useTranslations("Settings.push");
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const apiErrorMessage = useApiErrorMessage();

  //* 開關每次動作加一；動作進行中或期間開始的重讀，結果都不採用（權限對話框也會觸發 focus）
  const changes = useRef({ running: 0, generation: 0 });

  //* 每次回到這個頁面都重讀：使用者照說明去系統設定允許通知後回來，開關要能用
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      const { running, generation } = changes.current;
      if (running > 0) return;
      readPushState().then((next) => {
        const now = changes.current;
        if (active && now.running === 0 && now.generation === generation) {
          setState(next);
        }
      });
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  //* 別處（開啟推播的邀請卡）開關推播時跟著更新；自己的開關動作中則等它自己的結果
  useEffect(
    () =>
      onPushStateChange((next) => {
        if (changes.current.running > 0) return;
        changes.current.generation += 1; // A re-read already running is older
        setState(next);
      }),
    [],
  );

  //* server 沒設定推播（unconfigured）：整段不顯示，不怪罪瀏覽器
  if (!state || state === "unconfigured") return null;

  //* 不能在 enablePush 之前 await 任何東西：iOS 只接受點擊當下發出的權限請求
  const toggle = (on: boolean) => {
    setBusy(true);
    changes.current.running += 1;
    changes.current.generation += 1;
    (on ? enablePush() : disablePush())
      .then(setState)
      .catch((error: unknown) => {
        console.error("Failed to change Push:", error);
        toast.error(t(on ? "enableFailed" : "disableFailed"));
        return readPushState().then(setState);
      })
      .finally(() => {
        changes.current.running -= 1;
        setBusy(false);
      });
  };

  const sendTest = () => {
    setTesting(true);
    sendTestPush()
      .then(() => toast.success(t("testSent")))
      .catch((error: unknown) => {
        console.error("Failed to send a test Push:", error);
        toast.error(apiErrorMessage(error, t("testFailed")));
      })
      .finally(() => setTesting(false));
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
      {state === "needs-install" ? (
        <div className="rounded-2xl bg-primary-5 p-4">
          <p className="text-gray-800">{t("needsInstall.body")}</p>
          <Link
            href="/install"
            className="mt-3 inline-block rounded-full bg-primary px-5 py-2.5 font-semibold text-white transition hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {t("needsInstall.action")}
          </Link>
        </div>
      ) : state === "unsupported" ? (
        <p className="text-gray-700">{t("unsupported")}</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            <label
              htmlFor="push-device"
              className="font-semibold text-gray-800"
            >
              {t("deviceSwitch")}
            </label>
            <Switch
              id="push-device"
              checked={state === "enabled"}
              disabled={busy || state === "denied"}
              onCheckedChange={toggle}
            />
          </div>
          {state === "denied" && (
            <p className="mt-4 text-sm text-gray-800">
              {t(isIOS() ? "denied.ios" : "denied.generic")}
            </p>
          )}
          <p className="mt-4 text-sm text-gray-500">{t("description")}</p>
          {state === "enabled" && (
            <button
              type="button"
              onClick={sendTest}
              disabled={busy || testing}
              className="mt-4 rounded-full border border-primary px-5 py-2 text-sm font-semibold text-primary transition hover:bg-primary-5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50"
            >
              {t("testAction")}
            </button>
          )}
        </>
      )}
      <PushCategories />
    </section>
  );
}
