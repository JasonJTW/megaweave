import Constants from "expo-constants";

// Address search with Google's Places API (New). The key is a public one, like the
// website's; the bundle id header lets it be restricted to this app.

const API = "https://places.googleapis.com/v1";
const KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;

/** False in a build without a key: such a screen sends the user to the website instead. */
export const canSearchPlaces = Boolean(KEY);

export type PlaceSuggestion = { id: string; title: string; detail: string };

/** An address with coordinates, as POST /api/payments/checkout takes it. */
export type Place = {
  placeId?: string;
  name?: string;
  url?: string;
  fullAddress: string;
  province?: string;
  city?: string;
  route?: string;
  zipCode?: string;
  lat: number;
  lng: number;
};

type Autocomplete = {
  suggestions?: {
    placePrediction?: {
      placeId: string;
      text: { text: string };
      structuredFormat?: {
        mainText: { text: string };
        secondaryText?: { text: string };
      };
    };
  }[];
};
type Details = {
  id: string;
  formattedAddress?: string;
  displayName?: { text: string };
  googleMapsUri?: string;
  location: { latitude: number; longitude: number };
  addressComponents?: { longText: string; types: string[] }[];
};

async function request<T>(
  path: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
): Promise<T> {
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier;
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      "X-Goog-Api-Key": KEY ?? "",
      ...(bundleId && { "X-Ios-Bundle-Identifier": bundleId }),
    },
  });
  if (!response.ok) throw new Error(`Places ${response.status}`);
  return response.json() as Promise<T>;
}

/** Groups the searches for one address with its details, which Google bills as one. */
export const newSearchSession = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** Places in Taiwan that match. Always in Chinese: the driver reads the address. */
export async function searchPlaces(
  input: string,
  session: string,
): Promise<PlaceSuggestion[]> {
  const { suggestions = [] } = await request<Autocomplete>(
    "/places:autocomplete",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input,
        sessionToken: session,
        languageCode: "zh-TW",
        includedRegionCodes: ["tw"],
      }),
    },
  );
  return suggestions.flatMap(({ placePrediction: place }) =>
    place
      ? [
          {
            id: place.placeId,
            title: place.structuredFormat?.mainText.text ?? place.text.text,
            detail: place.structuredFormat?.secondaryText?.text ?? "",
          },
        ]
      : [],
  );
}

export async function getPlace(id: string, session: string): Promise<Place> {
  const query = new URLSearchParams({
    languageCode: "zh-TW",
    regionCode: "TW",
    sessionToken: session,
  });
  return toPlace(
    await request<Details>(`/places/${encodeURIComponent(id)}?${query}`, {
      headers: {
        "X-Goog-FieldMask":
          "id,displayName,formattedAddress,addressComponents,location,googleMapsUri",
      },
    }),
  );
}

/** The web's parseGooglePlace (client/utils/locationUtils.ts). */
export function toPlace(details: Details): Place {
  const component = (...types: string[]) =>
    details.addressComponents?.findLast((part) =>
      part.types.some((type) => types.includes(type)),
    )?.longText;
  const province = component("administrative_area_level_1");
  const locality = component("locality");
  return {
    placeId: details.id,
    name: details.displayName?.text,
    url: details.googleMapsUri,
    fullAddress: details.formattedAddress ?? details.displayName?.text ?? "",
    province,
    city:
      component(
        "sublocality_level_1",
        "administrative_area_level_2",
        "sublocality_level_2",
      ) ?? (locality === province ? undefined : locality),
    route: component("route"),
    zipCode: component("postal_code"),
    lat: details.location.latitude,
    lng: details.location.longitude,
  };
}
