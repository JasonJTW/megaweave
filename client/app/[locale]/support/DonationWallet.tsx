"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { DonationWallet as Wallet } from "@/lib/donationWallet";

const STATUS_MS = 4000;

type CopyStatus = { message: string; attempt: number };

/** The wallet card: shows the donation wallet and copies its address. */
export default function DonationWallet({ wallet }: { wallet: Wallet | null }) {
  const t = useTranslations("Support.wallet");
  const addressRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<CopyStatus>({ message: "", attempt: 0 });

  useEffect(() => {
    if (!status.message) return;
    const timer = setTimeout(
      () => setStatus((current) => ({ ...current, message: "" })),
      STATUS_MS,
    );
    return () => clearTimeout(timer);
  }, [status]);

  const announce = (message: string) =>
    setStatus((current) => ({ message, attempt: current.attempt + 1 }));

  async function copyAddress() {
    if (!wallet) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      announce(t("copied"));
    } catch {
      // Select the address so the visitor only has to press copy themselves.
      const address = addressRef.current;
      if (address) {
        address.focus();
        window.getSelection()?.selectAllChildren(address);
      }
      announce(t("copyFailed"));
    }
  }

  return (
    <div className="rounded-3xl bg-primary-5 p-5 md:p-7">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h3 className="type-h5">{t("heading")}</h3>
        <span className="shrink-0 rounded-full bg-primary-15 px-3 py-1.5 text-xs">
          {t("badge")}
        </span>
      </div>
      <p className="text-[15px] leading-relaxed text-primary-75">
        {t("intro")}
      </p>

      <p className="mb-2 mt-4 text-sm text-primary-75">{t("addressLabel")}</p>
      <div
        ref={addressRef}
        tabIndex={wallet ? -1 : undefined}
        className={`rounded-xl border border-dashed border-primary-50 bg-white p-4 text-[15px] leading-relaxed outline-none ${
          wallet
            ? "select-all break-all font-mono text-primary"
            : "text-primary-75"
        }`}
      >
        {wallet ? wallet.address : t("addressPending")}
      </div>

      <dl className="mt-4 flex flex-wrap gap-x-9 gap-y-3 text-[15px]">
        <div className="min-w-0">
          <dt className="mb-1.5 text-[13px] text-primary-75">{t("network")}</dt>
          <dd className="break-words">
            {wallet ? wallet.network : t("pending")}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="mb-1.5 text-[13px] text-primary-75">{t("token")}</dt>
          <dd className="break-words">
            {wallet ? wallet.token : t("pending")}
          </dd>
        </div>
      </dl>

      <button
        type="button"
        disabled={!wallet}
        onClick={copyAddress}
        className="type-button-b2 mt-6 w-full rounded-full bg-primary p-4 text-white transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-4 focus-visible:outline-megaweave-red-dark disabled:cursor-default disabled:bg-primary-15 disabled:text-primary-75 disabled:hover:opacity-100"
      >
        {wallet ? t("copy") : t("comingSoon")}
      </button>
      <p
        role="status"
        aria-live="polite"
        className="mt-2.5 min-h-5 text-sm text-primary"
      >
        {/* A new node per attempt, so a repeated message is announced again. */}
        {status.message && <span key={status.attempt}>{status.message}</span>}
      </p>
      <p className="mt-3 text-[13px] leading-relaxed text-primary-75">
        {t("notice")}
      </p>
    </div>
  );
}
