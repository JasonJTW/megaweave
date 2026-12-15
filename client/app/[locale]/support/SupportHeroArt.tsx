"use client";
// The home page's four mascots, tilted into a 2×2 block. Client-only because
// ElfIcon animates with framer-motion.

import { getHolidayTheme } from "@/app/components/holiday/holidayThemes";

const mascots = getHolidayTheme("default").gridIcons;

export default function SupportHeroArt() {
  return (
    <div
      aria-hidden
      className="mx-auto grid w-full max-w-[270px] -rotate-[7deg] grid-cols-2 gap-1 md:max-w-[390px]"
    >
      {mascots.map(({ id, Icon, color }) => (
        <div key={id} className="aspect-square" style={{ color }}>
          <Icon className="h-full w-full" />
        </div>
      ))}
    </div>
  );
}
