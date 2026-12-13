// Which holiday decorates the site. Switching holidays means setting
// NEXT_PUBLIC_HOLIDAY_THEME and redeploying; each theme below lists its assets.

import type { ComponentType } from "react";
import { z } from "zod";
import WeavingIcon from "../icons/WeavingIcon";
import ReuseIcon from "../icons/ReuseIcon";
import ElfIcon from "../icons/ElfIcon";
import CommonShareIcon from "../icons/CommonShareIcon";
import ChristmasStarIcon from "../icons/ChristmasStarIcon";
import ChristmasSockIcon from "../icons/ChristmasSockIcon";
import ChristmasTreeIcon from "../icons/ChristmasTreeIcon";
import ChristmasSnowmanIcon from "../icons/ChristmasSnowmanIcon";
import ChineseNewYearIcon1 from "../icons/ChineseNewYearIcon1";
import ChineseNewYearIcon2 from "../icons/ChineseNewYearIcon2";
import ChineseNewYearIcon3 from "../icons/ChineseNewYearIcon3";
import ChineseNewYearIcon4 from "../icons/ChineseNewYearIcon4";
import DragonBoatFestivalIcon1 from "../icons/DragonBoatFestivalIcon1";
import DragonBoatFestivalIcon2 from "../icons/DragonBoatFestivalIcon2";
import DragonBoatFestivalIcon3 from "../icons/DragonBoatFestivalIcon3";
import DragonBoatFestivalIcon4 from "../icons/DragonBoatFestivalIcon4";

type IconComponent = ComponentType<{ className?: string }>;

export interface HolidayTheme {
  /** The four home-page IconGrid tiles, each with the colour its `currentColor` parts take. */
  gridIcons: { id: string; Icon: IconComponent; color: string }[];
  /** A page-background effect, if the holiday has one. */
  backgroundEffect?: "snow";
}

const YELLOW = "#FABE50"; // Tailwind megaweave-yellow
const RED = "#C05421";
const GREEN = "#3B6232";
const BLUE = "#58A89B";

const HolidayThemeName = z.enum([
  "default",
  "christmas",
  "chineseNewYear",
  "dragonBoat",
]);
type HolidayThemeName = z.infer<typeof HolidayThemeName>;

const THEMES: Record<HolidayThemeName, HolidayTheme> = {
  default: {
    gridIcons: [
      { id: "reuse", Icon: ReuseIcon, color: YELLOW },
      { id: "elf", Icon: ElfIcon, color: RED },
      { id: "weaving", Icon: WeavingIcon, color: GREEN },
      { id: "common", Icon: CommonShareIcon, color: BLUE },
    ],
  },
  christmas: {
    gridIcons: [
      { id: "christmas-star", Icon: ChristmasStarIcon, color: YELLOW },
      { id: "christmas-sock", Icon: ChristmasSockIcon, color: RED },
      { id: "christmas-tree", Icon: ChristmasTreeIcon, color: GREEN },
      { id: "christmas-snowman", Icon: ChristmasSnowmanIcon, color: BLUE },
    ],
    backgroundEffect: "snow",
  },
  chineseNewYear: {
    gridIcons: [
      { id: "cny-1", Icon: ChineseNewYearIcon1, color: YELLOW },
      { id: "cny-2", Icon: ChineseNewYearIcon2, color: RED },
      { id: "cny-3", Icon: ChineseNewYearIcon3, color: GREEN },
      { id: "cny-4", Icon: ChineseNewYearIcon4, color: BLUE },
    ],
  },
  dragonBoat: {
    gridIcons: [
      { id: "dragon-boat-1", Icon: DragonBoatFestivalIcon1, color: YELLOW },
      { id: "dragon-boat-2", Icon: DragonBoatFestivalIcon2, color: RED },
      { id: "dragon-boat-3", Icon: DragonBoatFestivalIcon3, color: GREEN },
      { id: "dragon-boat-4", Icon: DragonBoatFestivalIcon4, color: BLUE },
    ],
  },
};

/** The theme a configured name selects; unset or unknown names get "default". */
export function getHolidayTheme(name: string | undefined): HolidayTheme {
  const parsed = HolidayThemeName.safeParse(name?.trim());
  return THEMES[parsed.success ? parsed.data : "default"];
}

export const activeHolidayTheme = getHolidayTheme(
  process.env.NEXT_PUBLIC_HOLIDAY_THEME,
);
