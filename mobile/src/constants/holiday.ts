import type { WebIconName } from "@/components/icons/web-icons";

// The holiday that decorates the home screen, mirroring the web client's
// client/app/components/holiday/holidayThemes.tsx. Set EXPO_PUBLIC_HOLIDAY_THEME to the
// value the web build uses (NEXT_PUBLIC_HOLIDAY_THEME) and rebuild.

export type HolidayTheme = {
  /** The four home-screen grid tiles, each with the colour its `currentColor` parts take. */
  gridIcons: readonly { icon: WebIconName; color: string }[];
  backgroundEffect?: "snow";
};

const YELLOW = "#FABE50";
const RED = "#C05421";
const GREEN = "#3B6232";
const BLUE = "#58A89B";

const THEMES = {
  default: {
    gridIcons: [
      { icon: "reuse", color: YELLOW },
      { icon: "elf", color: RED },
      { icon: "weaving", color: GREEN },
      { icon: "commonShare", color: BLUE },
    ],
  },
  christmas: {
    gridIcons: [
      { icon: "christmasStar", color: YELLOW },
      { icon: "christmasSock", color: RED },
      { icon: "christmasTree", color: GREEN },
      { icon: "christmasSnowman", color: BLUE },
    ],
    backgroundEffect: "snow",
  },
  chineseNewYear: {
    gridIcons: [
      { icon: "chineseNewYear1", color: YELLOW },
      { icon: "chineseNewYear2", color: RED },
      { icon: "chineseNewYear3", color: GREEN },
      { icon: "chineseNewYear4", color: BLUE },
    ],
  },
  dragonBoat: {
    gridIcons: [
      { icon: "dragonBoat1", color: YELLOW },
      { icon: "dragonBoat2", color: RED },
      { icon: "dragonBoat3", color: GREEN },
      { icon: "dragonBoat4", color: BLUE },
    ],
  },
} satisfies Record<string, HolidayTheme>;

/** An unknown or missing name falls back to the default tiles, as on the web. */
export function holidayTheme(name: string | undefined): HolidayTheme {
  return name && Object.hasOwn(THEMES, name)
    ? THEMES[name as keyof typeof THEMES]
    : THEMES.default;
}

export const activeHolidayTheme = holidayTheme(
  process.env.EXPO_PUBLIC_HOLIDAY_THEME,
);
