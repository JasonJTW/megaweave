import { deliveryView, sanitizeAddress, toPhone } from "@/lib/delivery";
import { toPlace } from "@/lib/places";

it.each([
  ["0912-345-678", "+886912345678"],
  ["+886 912 345 678", "+886912345678"],
  ["02 2345 6789", "+886223456789"],
  ["12345", null],
  ["09123456780987654321", null],
  ["", null],
])("reads the phone number %s", (text, expected) => {
  expect(toPhone(text)).toBe(expected);
});

it("sends Lalamove an address without a floor", () => {
  expect(sanitizeAddress("臺北市信義區市府路45 號號3樓之1, ")).toBe(
    "臺北市信義區市府路45 號",
  );
});

it("knows Lalamove's names for a stage, and cancels only before the pickup", () => {
  expect(deliveryView("ON_GOING")).toEqual({
    stage: "toPickup",
    step: 2,
    isCancellable: true,
    isFinal: false,
  });
  expect(deliveryView(" picked_up ").isCancellable).toBe(false);
  expect(deliveryView("CANCELED")).toMatchObject({ step: 0, isFinal: true });
  // The server stores a rejected order as FAILED.
  expect(deliveryView("FAILED")).toMatchObject({
    stage: "rejected",
    isCancellable: false,
    isFinal: true,
  });
  expect(deliveryView("SOMETHING_NEW")).toMatchObject({
    stage: "assigning",
    isCancellable: false,
    isFinal: false,
  });
});

it("reads a place in a municipality and in a county", () => {
  const part = (longText: string, ...types: string[]) => ({ longText, types });
  const place = (...addressComponents: ReturnType<typeof part>[]) =>
    toPlace({
      id: "p",
      formattedAddress: "x",
      location: { latitude: 1, longitude: 2 },
      addressComponents,
    });
  expect(
    place(
      part("市府路", "route"),
      part("信義區", "administrative_area_level_2"),
      part("臺北市", "administrative_area_level_1"),
      part("110", "postal_code"),
    ),
  ).toMatchObject({
    province: "臺北市",
    city: "信義區",
    route: "市府路",
    zipCode: "110",
    lat: 1,
    lng: 2,
  });
  expect(
    place(
      part("員林市", "locality"),
      part("彰化縣", "administrative_area_level_1"),
    ).city,
  ).toBe("員林市");
});
