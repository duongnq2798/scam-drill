/** Dates in the reader's own time zone, in English (the pages are English). */
const locale = (): string => {
  const l = typeof navigator !== "undefined" ? navigator.language : "en-US";
  return l.toLowerCase().startsWith("en") ? l : "en-US";
};

export function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}

export function day(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(d);
}

/** "Lan’s", with a typographic apostrophe. */
export const possessive = (name: string): string => `${name}’s`;
