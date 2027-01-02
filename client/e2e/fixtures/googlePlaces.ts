import type { Locator, Page } from "@playwright/test";

const PICK = "e2e:pick-place";

const PLACE = {
  place_id: "e2e-place-xinyi",
  name: "信義區公所",
  formatted_address: "110台北市信義區信義路五段15號",
};

/** What the API stores for the stubbed place, for a post created without the form. */
export const STORED_PLACE = {
  place_id: PLACE.place_id,
  location_name: PLACE.name,
  full_address: PLACE.formatted_address,
  lat: 25.0329,
  lng: 121.5687,
};

/**
 * Stands in for Google's address suggestions, which E2E blocks (fixtures/base.ts). Call it
 * before the page loads; `pickPlace` then picks the one suggestion.
 */
export async function stubGooglePlaces(page: Page): Promise<void> {
  await page.addInitScript(
    ({ place, lat, lng, pick }) => {
      class Autocomplete {
        private picked = { ...place, lat, lng };
        constructor(private input: HTMLInputElement) {}
        addListener(_event: string, listener: () => void) {
          this.input.addEventListener(pick, (event) => {
            this.picked = {
              ...place,
              lat,
              lng,
              ...(event as CustomEvent).detail,
            };
            listener();
          });
        }
        getPlace() {
          const { lat, lng, ...picked } = this.picked;
          return {
            ...picked,
            geometry: { location: { lat: () => lat, lng: () => lng } },
          };
        }
      }
      Object.assign(window, {
        google: {
          maps: {
            places: { Autocomplete },
            event: { clearInstanceListeners: () => {} },
          },
        },
      });
    },
    { place: PLACE, lat: STORED_PLACE.lat, lng: STORED_PLACE.lng, pick: PICK },
  );
}

/** Picks the stubbed suggestion in a location field, or another place given as `place`. */
export async function pickPlace(
  input: Locator,
  place: { formatted_address?: string; lat?: number; lng?: number } = {},
): Promise<void> {
  await input.evaluate(
    (element, { pick, place }) =>
      element.dispatchEvent(new CustomEvent(pick, { detail: place })),
    { pick: PICK, place },
  );
}
