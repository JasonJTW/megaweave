// A post's expiry date as the calendar day it was picked as, "2026-12-30". Days follow
// Taipei time wherever the phone is (client/i18n/timeZone.ts), which has no daylight
// saving, so a fixed offset will do.
const TAIPEI = "+08:00";
const TAIPEI_MS = 8 * 60 * 60 * 1000;

export type Day = string;

const dayOfUtc = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

/** The day a moment falls on. */
export const dayOf = (date: Date): Day => dayOfUtc(date.getTime() + TAIPEI_MS);

export const today = (now = Date.now()): Day => dayOf(new Date(now));

/**
 * The last second of the day: the post is up all through its expiry date. The database keeps
 * whole seconds and rounds 23:59:59.999 up, to the next day.
 */
export const endOfDay = (day: Day): Date =>
  new Date(`${day}T23:59:59${TAIPEI}`);

/** A moment inside the day, for formatting it in APP_TIME_ZONE. */
export const noonOf = (day: Day): Date => new Date(`${day}T12:00:00${TAIPEI}`);

/** The first day of the month `offset` months from the day's. */
export function monthOf(day: Day, offset = 0): Day {
  const [year, month] = day.split("-").map(Number);
  return dayOfUtc(Date.UTC(year, month - 1 + offset, 1));
}

/** The month's days in weeks of 7, null outside it. `weekStart` 0 is Sunday. */
export function weeksOf(day: Day, weekStart: 0 | 1): (Day | null)[][] {
  const [year, month] = day.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (first.getUTCDay() - weekStart + 7) % 7;
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const date = week * 7 + column - lead + 1;
      return date >= 1 && date <= length
        ? dayOfUtc(Date.UTC(year, month - 1, date))
        : null;
    }),
  );
}
