import { useEffect, useRef, useState } from "react";
import {
  GOOGLE_AUTOCOMPLETE_FIELDS,
  parseGooglePlace,
} from "@/utils/locationUtils";

export interface PickedPlace {
  address: string;
  lat: number;
  lng: number;
}

/**
 * Google's address suggestions for the input that gets the returned ref, whenever it is
 * mounted. `onPick` gets only a place with an address and coordinates: Enter on typed text
 * reports one with neither.
 */
export function usePlaceAutocomplete(onPick: (place: PickedPlace) => void) {
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const onPickRef = useRef(onPick);
  useEffect(() => {
    onPickRef.current = onPick;
  });

  useEffect(() => {
    if (!input) return;
    let autocomplete: google.maps.places.Autocomplete | null = null;
    const attach = () => {
      if (!window.google?.maps?.places) return false;
      autocomplete = new window.google.maps.places.Autocomplete(input, {
        componentRestrictions: { country: "tw" },
        fields: GOOGLE_AUTOCOMPLETE_FIELDS,
      });
      autocomplete.addListener("place_changed", () => {
        const {
          full_address: address,
          lat,
          lng,
        } = parseGooglePlace(autocomplete?.getPlace());
        if (address && lat !== undefined && lng !== undefined) {
          onPickRef.current({ address, lat, lng });
        }
      });
      return true;
    };
    // The layout loads Google's script without waiting for it
    let timer: number | undefined;
    if (!attach()) {
      timer = window.setInterval(() => {
        if (attach()) window.clearInterval(timer);
      }, 300);
    }
    return () => {
      window.clearInterval(timer);
      if (autocomplete) {
        window.google.maps.event.clearInstanceListeners(autocomplete);
      }
    };
  }, [input]);

  return setInput;
}
