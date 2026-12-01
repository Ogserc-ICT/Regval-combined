/** Dates and times on the Messages screens, always in Africa/Lagos (docs/PLAN.md §11l). */

const TZ = "Africa/Lagos";
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short" });
const fullFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** YYYY-MM-DD in Lagos. */
export const lagosDayKey = (iso: string | Date) => dayKeyFmt.format(new Date(iso));
export const clock = (iso: string) => timeFmt.format(new Date(iso));
export const fullStamp = (iso: string) => fullFmt.format(new Date(iso));

/** "Today", "Yesterday", or the full date: the separators between days in a conversation. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const key = lagosDayKey(iso);
  if (key === lagosDayKey(now)) return "Today";
  if (key === lagosDayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return dayFmt.format(new Date(iso));
}

/** For the conversation list: the time today, otherwise the date. */
export function listStamp(iso: string, now: Date = new Date()): string {
  if (lagosDayKey(iso) === lagosDayKey(now)) return clock(iso);
  if (lagosDayKey(iso) === lagosDayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return shortDayFmt.format(new Date(iso));
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}
