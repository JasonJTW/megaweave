import { useCallback } from "react";
import { useTranslations } from "use-intl";

import { ApiError } from "@/lib/api";

// What the server sends as the author of an organisation that posts anonymously
// (client/lib/orgContact.ts).
const ANONYMOUS_PUBLISHER = "org-anonymous";

/** The name to show for an author or the other side of a chat. */
export function useDisplayName() {
  const t = useTranslations("Publisher");
  return useCallback(
    (name: string | null | undefined) =>
      name === ANONYMOUS_PUBLISHER ? t("anonymous") : (name ?? ""),
    [t],
  );
}

/**
 * Words an error thrown by apiGet/apiPost/...: the web's `Errors` translation of its code,
 * `fallback` for a server error without a code, or "can't reach the server".
 */
export function useApiErrorMessage() {
  const t = useTranslations("Errors");
  const tApp = useTranslations("App");
  return useCallback(
    (error: unknown, fallback?: string): string => {
      if (!(error instanceof ApiError)) return tApp("networkError");
      if (!error.code) return fallback ?? t("UNKNOWN");
      const code = error.code as Parameters<typeof t.has>[0];
      return t.has(code) ? t(code, error.params as never) : t("UNKNOWN");
    },
    [t, tApp],
  );
}

type Named = { id?: number | null; name_en?: string | null };

/** A category's name, by id; its English name while the catalogs don't know the id. */
export function useCategoryName() {
  const t = useTranslations("Categories");
  return useCallback(
    (category: Named | null | undefined): string => {
      const key = String(category?.id ?? "") as Parameters<typeof t.has>[0];
      return key && t.has(key) ? t(key) : (category?.name_en?.trim() ?? "");
    },
    [t],
  );
}

/** A post's condition, by level; the server's name for a level the catalogs don't know. */
export function useConditionName() {
  const t = useTranslations("Conditions");
  return useCallback(
    (post: {
      condition_level?: number | null;
      condition_name?: string | null;
    }): string => {
      const key = `${post.condition_level}.name` as "1.name";
      return t.has(key) ? t(key) : (post.condition_name ?? "");
    },
    [t],
  );
}
