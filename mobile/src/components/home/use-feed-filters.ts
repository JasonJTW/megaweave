import { useCallback, useState } from "react";

import type { LocationPart } from "@/components/home/post-card";

export type PostType = "share" | "wish";

/** What the server filters by: the web feed's query params (HomeFeed.tsx `getKey`). */
type Applied = {
  search: string;
  categoryId: number | null;
  location: string;
  city: string;
  province: string;
  type: PostType | null;
};

const NONE: Applied = {
  search: "",
  categoryId: null,
  location: "",
  city: "",
  province: "",
  type: null,
};

function toQuery(applied: Applied): string {
  const params = new URLSearchParams();
  if (applied.search) params.append("search", applied.search);
  if (applied.categoryId !== null) {
    params.append("category_id", String(applied.categoryId));
  }
  if (applied.location) params.append("location", applied.location);
  if (applied.city) params.append("city", applied.city);
  if (applied.province) params.append("province", applied.province);
  if (applied.type) params.append("type", applied.type);
  return params.toString();
}

export type FeedFilters = ReturnType<typeof useFeedFilters>;

/**
 * The home feed's filters. The search and location boxes only filter once submitted (a
 * search costs an embedding call), but emptying one drops its filter at once.
 */
export function useFeedFilters() {
  const [applied, setApplied] = useState(NONE);
  const [searchText, setSearchText] = useState("");
  const [locationText, setLocationText] = useState("");
  const [hideOverdue, setHideOverdue] = useState(false);

  const apply = useCallback(
    (change: Partial<Applied>) =>
      setApplied((previous) => ({ ...previous, ...change })),
    [],
  );

  function submitLocation() {
    const location = locationText.trim();
    // The box also shows a place picked on a card; that one is already applied.
    if (
      !location ||
      [applied.province, applied.city, applied.location].includes(location)
    ) {
      return;
    }
    // The server ignores `location` next to a city or province, so the typed place
    // replaces them. (On the web, Google Places fills all three together.)
    apply({ location, city: "", province: "" });
  }

  return {
    applied,
    /** `applied` as query params, without page and limit. */
    query: toQuery(applied),
    hideOverdue,
    toggleHideOverdue: () => setHideOverdue((previous) => !previous),

    searchText,
    changeSearchText(text: string) {
      setSearchText(text);
      if (!text.trim()) apply({ search: "" });
    },
    locationText,
    changeLocationText(text: string) {
      setLocationText(text);
      if (!text.trim()) apply({ location: "", city: "", province: "" });
    },
    /** Applies both text boxes. */
    submit() {
      apply({ search: searchText.trim() });
      submitLocation();
    },

    setCategory: (categoryId: number | null) => apply({ categoryId }),
    toggleType: (type: PostType) =>
      apply({ type: applied.type === type ? null : type }),

    /** A tap on one part of a card's location. Stable, so memoised cards don't rerender. */
    pickPlace: useCallback(
      ({ field, value }: LocationPart) => {
        setLocationText(value);
        if (field === "province") {
          apply({ province: value, city: "", location: "" });
        } else if (field === "city") {
          apply({ city: value, location: "" });
        } else {
          apply({ location: value });
        }
      },
      [apply],
    ),
    removePlace(field: "province" | "city" | "location") {
      if (locationText.trim() === applied[field]) setLocationText("");
      apply({ [field]: "" });
    },
  };
}
