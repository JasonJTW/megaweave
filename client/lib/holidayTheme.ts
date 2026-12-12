// Which holiday decorates the site. Switching holidays means setting
// NEXT_PUBLIC_HOLIDAY_THEME and redeploying; the assets for each theme live in
// app/components/holiday/holidayThemes.tsx.

export const HOLIDAY_THEMES = [
  "default",
  "christmas",
  "chineseNewYear",
  "dragonBoat",
] as const;

export type HolidayThemeName = (typeof HOLIDAY_THEMES)[number];

/** Maps a configured value to a known theme; unset or unknown values fall back to "default". */
export function resolveHolidayTheme(raw: string | undefined): HolidayThemeName {
  const value = raw?.trim();
  return (HOLIDAY_THEMES as readonly string[]).includes(value ?? "")
    ? (value as HolidayThemeName)
    : "default";
}
