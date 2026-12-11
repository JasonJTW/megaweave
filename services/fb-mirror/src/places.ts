//* Resolves the agent's location query (e.g. "捷運古亭站") to a place with Google Places (New)
//* Text Search, shaped and cut to the API's location limits.
import type { MirroredPostLocation } from "./api.ts";

interface PlacesResponse {
  places?: {
    id?: string;
    displayName?: { text?: string };
    formattedAddress?: string;
    googleMapsUri?: string;
    location?: { latitude?: number; longitude?: number };
    addressComponents?: { longText?: string; types?: string[] }[];
  }[];
}

const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.googleMapsUri",
  "places.location",
  "places.addressComponents",
].join(",");

function within(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined;
  return value.length <= max ? value : undefined;
}

export function toLocation(response: PlacesResponse): MirroredPostLocation | null {
  const place = response.places?.[0];
  const lat = place?.location?.latitude;
  const lng = place?.location?.longitude;
  if (!place?.id || !place.formattedAddress || typeof lat !== "number" || typeof lng !== "number") return null;
  if (place.id.length > 255 || place.formattedAddress.length > 500) return null;

  const component = (type: string) => place.addressComponents?.find((c) => c.types?.includes(type))?.longText;
  const location: MirroredPostLocation = {
    placeId: place.id,
    fullAddress: place.formattedAddress,
    lat,
    lng,
    name: within(place.displayName?.text, 255),
    url: within(place.googleMapsUri, 500),
    province: within(component("administrative_area_level_1"), 50),
    city: within(component("locality") ?? component("administrative_area_level_2"), 50),
    route: within(component("route"), 100),
    zip: within(component("postal_code"), 10),
  };
  //* Fields left undefined drop out of the JSON body; a value over its column limit is left out
  return location;
}

export async function resolveLocation(
  query: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MirroredPostLocation | null> {
  const response = await fetchImpl("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": FIELD_MASK },
    body: JSON.stringify({ textQuery: query, languageCode: "zh-TW", regionCode: "TW" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Places API → HTTP ${response.status}`);
  return toLocation((await response.json()) as PlacesResponse);
}
