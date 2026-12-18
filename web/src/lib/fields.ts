/**
 * The sign-up form and the judge call-in's scenario menu: their values, the rules the API applies (copied, never imported: the
 * pages never bundle server code; test/web/fields-parity.test.ts keeps them equal), and the bodies sent. No imports, so the
 * server tests can load it.
 */

/** The 9 relationship values the API accepts (src/characters/prompts.ts RELATIONSHIPS), sent lowercase as they are. */
export const RELATIONSHIPS = [
  { value: "son", label: "Son" },
  { value: "daughter", label: "Daughter" },
  { value: "child", label: "Child" },
  { value: "kid", label: "Kid" },
  { value: "grandson", label: "Grandson" },
  { value: "granddaughter", label: "Granddaughter" },
  { value: "grandchild", label: "Grandchild" },
  { value: "nephew", label: "Nephew" },
  { value: "niece", label: "Niece" },
] as const;

export const VN_TIME_ZONE = "Asia/Ho_Chi_Minh";
export const US_TIME_ZONES = [
  { value: "America/New_York", label: "Eastern time (New York)" },
  { value: "America/Chicago", label: "Central time (Chicago)" },
  { value: "America/Denver", label: "Mountain time (Denver)" },
  { value: "America/Los_Angeles", label: "Pacific time (Los Angeles)" },
] as const;

/** The parent's call windows, in their local time (src/schedule/windows.ts). */
export const WINDOWS = [
  { value: "morning", label: "Morning", hours: "08:00–12:00" },
  { value: "afternoon", label: "Afternoon", hours: "12:00–17:00" },
  { value: "evening", label: "Evening", hours: "17:00–21:00" },
] as const;

/**
 * The judge path's scenarios, with the catalog's titles (src/scenarios/catalog.ts) and a short name, in the call-in menu's key
 * order (1, 2, 3: src/calls/call-in.ts CALL_IN_SCENARIOS.en).
 */
export const JUDGE_SCENARIOS = [
  { id: "us_tax", short: "Fake tax office", title: "Fake tax office: pay back taxes today or be arrested" },
  { id: "us_bank_fraud", short: "Fake bank fraud team", title: "Fake bank fraud team: confirm your card to stop a charge" },
  { id: "us_grandchild_bail", short: "Grandchild in jail", title: "Grandchild in jail: please send bail and don't tell Mom" },
] as const;

export const MAX_NAME_LENGTH = 30;
/** One to three words of letters in any script, with their accents; a hyphen or apostrophe may join letters in a word (the API's rule). */
const NAME = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*(?: [\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*){0,2}$/u;

/** The stop phrase the calls teach (src/safety/lexicon.ts STOP_PHRASE), quoted on the pages. */
export const STOP_PHRASE = { en: "stop the drill", vi: "dừng tập" } as const;

export const normalizeName = (v: string): string => v.normalize("NFC").trim().replace(/\s+/g, " ");
export const isName = (v: string): boolean => {
  const n = normalizeName(v);
  return n.length > 0 && n.length <= MAX_NAME_LENGTH && NAME.test(n);
};

export type Region = "VN" | "US";
export type Lang = "vi" | "en";

/** The call language is fixed by where the parent lives (the API's LANG_FOR_REGION): never a separate choice. */
export const langForRegion = (r: Region): Lang => (r === "VN" ? "vi" : "en");
export const LANG_NAME: Record<Lang, string> = { vi: "Vietnamese", en: "English" };

export interface SignUpValues {
  accessCode: string;
  parentFirstName: string;
  parentPhone: string;
  region: Region | "";
  tz: string;
  windows: string[];
  childFirstName: string;
  relationship: string;
}
export type SignUpField = keyof SignUpValues;
export type Errors<K extends string> = Partial<Record<K, string>>;

/** The fields in page order: the error summary lists them, and focus goes to the first one wrong. */
export const SIGN_UP_ORDER: readonly SignUpField[] = [
  "accessCode", "parentFirstName", "region", "parentPhone", "tz", "windows", "childFirstName", "relationship",
];

export const emptySignUp = (): SignUpValues => ({
  accessCode: "", parentFirstName: "", parentPhone: "", region: "", tz: "", windows: [], childFirstName: "", relationship: "",
});

const NAME_HINT = "Use one to three words of letters, up to 30 characters.";

export function validateSignUp(v: SignUpValues): Errors<SignUpField> {
  const e: Errors<SignUpField> = {};
  if (!v.accessCode.trim()) e.accessCode = "Enter the access code.";
  if (!normalizeName(v.parentFirstName)) e.parentFirstName = "Enter your parent’s first name.";
  else if (!isName(v.parentFirstName)) e.parentFirstName = NAME_HINT;
  if (!v.region) e.region = "Choose where your parent lives.";
  if (!v.parentPhone.trim()) e.parentPhone = "Enter your parent’s phone number.";
  if (v.region === "US" && !US_TIME_ZONES.some((z) => z.value === v.tz)) e.tz = "Choose your parent’s time zone.";
  if (v.windows.length === 0) e.windows = "Pick at least one time of day.";
  if (!normalizeName(v.childFirstName)) e.childFirstName = "Enter your first name.";
  else if (!isName(v.childFirstName)) e.childFirstName = NAME_HINT;
  if (!RELATIONSHIPS.some((r) => r.value === v.relationship)) e.relationship = "Choose how you are related.";
  return e;
}

export interface EnrollBody {
  accessCode: string;
  parentFirstName: string;
  parentPhone: string;
  lang: Lang;
  region: Region;
  tz: string;
  windows: string[];
  childFirstName: string;
  relationship: string;
}

/** The POST /api/enroll body of a valid form: names normalised, the region's language, Vietnam's own zone, windows in day order. */
export function toEnrollBody(v: SignUpValues): EnrollBody {
  return {
    accessCode: v.accessCode.trim(),
    parentFirstName: normalizeName(v.parentFirstName),
    parentPhone: v.parentPhone.trim(),
    lang: langForRegion(v.region as Region),
    region: v.region as Region,
    tz: v.region === "VN" ? VN_TIME_ZONE : v.tz,
    windows: WINDOWS.map((w) => w.value).filter((w) => v.windows.includes(w)),
    childFirstName: normalizeName(v.childFirstName),
    relationship: v.relationship,
  };
}
