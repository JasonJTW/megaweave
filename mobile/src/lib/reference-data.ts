import useSWR from "swr";

// Shapes from server/openapi.yaml (#/components/schemas/Category, Condition). Show their
// names through the `Categories` / `Conditions` catalogs, not `name_en` / `name`.
export type Category = { id: number; name_en: string | null };
export type Condition = {
  id: number;
  level: number;
  name: string;
  description: string | null;
};

/** The active categories; empty until they load. */
export function useCategories(): Category[] {
  const { data } = useSWR<{ categories: Category[] }>("/api/categories");
  return data?.categories ?? [];
}

/** The active condition levels; empty until they load. */
export function useConditions(): Condition[] {
  const { data } = useSWR<{ conditions: Condition[] }>("/api/conditions");
  return data?.conditions ?? [];
}
