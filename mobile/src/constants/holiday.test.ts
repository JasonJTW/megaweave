import { WEB_ICONS } from "@/components/icons/web-icons";
import { holidayTheme } from "@/constants/holiday";

it.each(["default", "christmas", "chineseNewYear", "dragonBoat"])(
  "the %s theme has four tiles drawn from the web's icons",
  (name) => {
    const { gridIcons } = holidayTheme(name);
    expect(gridIcons).toHaveLength(4);
    for (const { icon } of gridIcons) expect(WEB_ICONS[icon]).toContain("<svg");
  },
);

it("only Christmas snows", () => {
  expect(holidayTheme("christmas").backgroundEffect).toBe("snow");
  expect(holidayTheme("default").backgroundEffect).toBeUndefined();
});

it("falls back to the default tiles for a missing or unknown name", () => {
  expect(holidayTheme(undefined)).toBe(holidayTheme("default"));
  expect(holidayTheme("halloween")).toBe(holidayTheme("default"));
  expect(holidayTheme("toString")).toBe(holidayTheme("default"));
});
