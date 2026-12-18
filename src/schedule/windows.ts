import type { Window } from "../domain/types.js";

const MINUTE_MS = 60_000;
const SLOT_MS = 15 * MINUTE_MS;
const DAY_MS = 86_400_000;
/** If the requested span has no allowed slot (for example a window list that never fits), the search runs this much further. */
const EXTRA_SEARCH_DAYS = 14;

/** Parent local hours of each window: [start, end). Together they are 08:00-21:00; 21:00-08:00 is quiet. */
const HOURS: Record<Window, readonly [number, number]> = { morning: [8, 12], afternoon: [12, 17], evening: [17, 21] };
const QUIET_FROM = 21;
const QUIET_TO = 8;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric" });
    formatters.set(tz, f);
  }
  return f;
}

/** Local hour (0-23) and minute at `at` in the IANA zone `tz`. */
export function localTime(at: Date, tz: string): { hour: number; minute: number } {
  let hour = 0;
  let minute = 0;
  for (const p of formatter(tz).formatToParts(at)) {
    if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
  }
  return { hour, minute };
}

/** True from 21:00 to 07:59 parent local time. */
export function isQuietHour(at: Date, tz: string): boolean {
  const { hour } = localTime(at, tz);
  return hour >= QUIET_FROM || hour < QUIET_TO;
}

/** The window the local time falls in, or null in quiet hours. */
export function windowAt(at: Date, tz: string): Window | null {
  const { hour } = localTime(at, tz);
  for (const w of Object.keys(HOURS) as Window[]) {
    const [from, to] = HOURS[w];
    if (hour >= from && hour < to) return w;
  }
  return null;
}

/**
 * A random 15-minute slot between `from + minDays` and `from + maxDays` that falls in one of the parent's windows (all three if the list is empty)
 * and never in quiet hours. Slots are uniform; the search steps 15 minutes forward and goes up to 14 days past `maxDays` if the span has none.
 */
export function randomTimeInWindows(o: { from: Date; minDays: number; maxDays: number; windows: Window[]; tz: string; rng: () => number }): Date {
  const allowed = new Set<Window>(o.windows.length > 0 ? o.windows : ["morning", "afternoon", "evening"]);
  const start = Math.ceil((o.from.getTime() + o.minDays * DAY_MS) / SLOT_MS) * SLOT_MS;
  const end = o.from.getTime() + Math.max(o.maxDays, o.minDays) * DAY_MS;
  const collect = (to: number): number[] => {
    const slots: number[] = [];
    for (let t = start; t <= to; t += SLOT_MS) {
      const w = windowAt(new Date(t), o.tz);
      if (w !== null && allowed.has(w)) slots.push(t);
    }
    return slots;
  };
  let slots = collect(end);
  if (slots.length === 0) slots = collect(end + EXTRA_SEARCH_DAYS * DAY_MS);
  if (slots.length === 0) throw new Error(`no allowed time slot for tz ${o.tz}`);
  const i = Math.min(slots.length - 1, Math.max(0, Math.floor(o.rng() * slots.length)));
  return new Date(slots[i] as number);
}

/** The first 15-minute slot at or after `from` inside one of the windows (all if empty) and outside quiet hours. */
export function nextAllowedSlot(from: Date, windows: Window[], tz: string): Date {
  const allowed = new Set<Window>(windows.length > 0 ? windows : ["morning", "afternoon", "evening"]);
  const start = Math.ceil(from.getTime() / SLOT_MS) * SLOT_MS;
  for (let t = start; t <= start + (EXTRA_SEARCH_DAYS + 1) * DAY_MS; t += SLOT_MS) {
    const w = windowAt(new Date(t), tz);
    if (w !== null && allowed.has(w)) return new Date(t);
  }
  throw new Error(`no allowed time slot for tz ${tz}`);
}

/** True when `at` is inside one of the windows (all if empty) and not in quiet hours. */
export function inAllowedWindow(at: Date, windows: Window[], tz: string): boolean {
  const w = windowAt(at, tz);
  return w !== null && (windows.length === 0 || windows.includes(w));
}
