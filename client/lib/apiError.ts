import type { useTranslations } from "next-intl";
import type zhTW from "@/messages/zh-TW.json";

//* server 錯誤回應 `{ code, errorMessage, params?, requestId? }`（code 清單見 server/src/utils/errorCodes.ts）
//* 使用者看到的文字一律依 `code` 查 Errors namespace；`errorMessage` 是給 log 的英文，不直接顯示
export type ErrorsTranslator = ReturnType<typeof useTranslations<"Errors">>;
type ErrorKey = keyof (typeof zhTW)["Errors"];

//* 沒有 translator 可用的地方（services）丟這個，由 UI 層用 translateApiError 翻譯
export class ApiError extends Error {
  constructor(
    readonly body: unknown,
    readonly status?: number,
  ) {
    const { errorMessage } = (body ?? {}) as { errorMessage?: unknown };
    super(
      typeof errorMessage === "string" ? errorMessage : "API request failed",
    );
    this.name = "ApiError";
  }
}

//* 使用者自己解決不了、會來回報的錯誤：附上問題代碼，用它能在 server log 找到原因
//* 其他錯誤（格式不對、密碼錯誤…）訊息本身就說明了怎麼辦，不附
const REPORTABLE = new Set([
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
  "INVALID_REQUEST",
  "INVALID_SOCIAL_TOKEN",
  "DELIVERY_PROVIDER_ERROR",
]);

//* 有 code：翻譯（未知 code 顯示通用訊息）
//* 沒有 code（網路錯誤、非 JSON 回應、res.ok 但 success: false…）：用 fallback，沒給就顯示通用訊息
export function translateApiError(
  t: ErrorsTranslator,
  error: unknown,
  fallback?: string,
): string {
  const body = error instanceof ApiError ? error.body : error;
  const { code, params, requestId } = (body ?? {}) as {
    code?: unknown;
    params?: unknown;
    requestId?: unknown;
  };
  if (typeof code !== "string") return fallback ?? t("UNKNOWN");
  const known = t.has(code as ErrorKey);
  const message = known
    ? t(code as ErrorKey, params as Record<string, string | number>)
    : t("UNKNOWN");
  if (typeof requestId !== "string" || (known && !REPORTABLE.has(code))) {
    return message;
  }
  return t("WITH_REQUEST_ID", { message, requestId });
}
