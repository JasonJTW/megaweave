"use client";

import useSWR from "swr";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";

//* 推播分類（Push Category）開關：屬於帳號，所有裝置共用。系統公告一律推播，只顯示不能關
const CATEGORIES = [
  "messages",
  "weaves",
  "comments",
  "likes",
  "orders",
  "organisation",
] as const;

type PushCategory = (typeof CATEGORIES)[number];
type PushPreferences = Record<PushCategory, boolean>;

const KEY = "/api/push/preferences";

export default function PushCategories() {
  const t = useTranslations("Settings.push.categories");
  const { data, mutate } = useSWR<PushPreferences>(KEY, {
    revalidateOnFocus: false,
  });

  const toggle = (category: PushCategory, on: boolean) => {
    mutate(
      api<PushPreferences>(KEY, {
        method: "PATCH",
        body: { [category]: on },
      }),
      {
        optimisticData: (current) =>
          ({ ...current, [category]: on }) as PushPreferences,
        rollbackOnError: true,
        populateCache: true,
        revalidate: false,
      },
    ).catch((error: unknown) => {
      console.error("Failed to change Push Category:", error);
      toast.error(t("saveFailed"));
    });
  };

  return (
    <fieldset className="mt-6 border-t border-gray-100 pt-6">
      <legend className="mb-1 font-semibold text-gray-800">{t("title")}</legend>
      <p className="mb-4 text-sm text-gray-500">{t("description")}</p>
      <ul className="space-y-4">
        {CATEGORIES.map((category) => (
          <li
            key={category}
            className="flex items-center justify-between gap-4"
          >
            <label
              htmlFor={`push-category-${category}`}
              className="text-gray-800"
            >
              {t(category)}
            </label>
            <Switch
              id={`push-category-${category}`}
              checked={data?.[category] ?? false}
              disabled={!data}
              onCheckedChange={(on) => toggle(category, on)}
            />
          </li>
        ))}
        <li className="flex items-center justify-between gap-4">
          <label htmlFor="push-category-system" className="text-gray-800">
            {t("system")}
            <span className="block text-sm text-gray-500">
              {t("systemAlwaysOn")}
            </span>
          </label>
          <Switch id="push-category-system" checked disabled />
        </li>
      </ul>
    </fieldset>
  );
}
