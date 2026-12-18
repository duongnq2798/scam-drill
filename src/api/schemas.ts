import { z } from "zod";
import { RELATIONSHIPS } from "../characters/prompts.js";
import type { ScenarioId } from "../scenarios/catalog.js";

/** Request bodies and path parameters of the public API (sign-up, family page, judge path), checked with zod. */

export const VN_TIME_ZONE = "Asia/Ho_Chi_Minh";
/** The time zones a US parent can pick at sign-up. */
export const US_TIME_ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"] as const;
/** The judge path's scenarios (English, US); one is picked at random when the judge chooses none. */
export const JUDGE_SCENARIOS = ["us_tax", "us_bank_fraud", "us_grandchild_bail"] as const satisfies readonly ScenarioId[];

/** A family token: 32 random bytes in base64url (Repo.createEnrollment). */
export const FAMILY_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** A judge run id: 16 random bytes in base64url. */
export const RUN_ID = /^[A-Za-z0-9_-]{22}$/;

export const MAX_NAME_LENGTH = 30;
/**
 * Letters (any script, with their accents), one to three words: a name, never a phrase. Names are spoken word for word to the
 * number entered ("Hello <name>, ... calling for <child>"), so "the IRS about your taxes" must not fit. Inside a word a single
 * hyphen or apostrophe may join letters (ruling R67: "Anne-Marie", "O'Brien", "D’Angelo").
 */
const NAME = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*(?: [\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*){0,2}$/u;

/** NFC, outer spaces removed, inner runs of spaces made one. */
export const normalizeName = (v: string): string => v.normalize("NFC").trim().replace(/\s+/g, " ");

/** A required first name: one to three words of letters, 1 to 30 characters. */
const NameField = z.string().max(200).transform(normalizeName).pipe(z.string().min(1).max(MAX_NAME_LENGTH).regex(NAME));

/** The judge's optional first name: absent or blank means none (""). */
const OptionalName = z
  .string()
  .max(200)
  .transform(normalizeName)
  .pipe(z.union([z.literal(""), z.string().max(MAX_NAME_LENGTH).regex(NAME)]))
  .optional()
  .transform((v) => v ?? "");

const Windows = z
  .array(z.enum(["morning", "afternoon", "evening"]))
  .min(1)
  .max(3)
  .refine((ws) => new Set(ws).size === ws.length, "each window at most once");

/** Ruling R65: the call language is fixed by the region for this build (Vietnam: Vietnamese, the US: English). */
export const LANG_FOR_REGION = { VN: "vi", US: "en" } as const;

/**
 * POST /api/enroll. `tz`: Vietnam has one time zone (absent or Asia/Ho_Chi_Minh); a US parent needs one of the four US zones.
 * `lang` may be left out; when given it must be the region's language (ruling R65), else 400 on `lang`. The output carries the
 * resolved `tz` and `lang`. The access code is checked before this schema (it counts tries), so it is only a string here.
 */
const EnrollFields = z.object({
  accessCode: z.string(),
  parentFirstName: NameField,
  parentPhone: z.string().min(1).max(32),
  lang: z.enum(["en", "vi"]).optional(),
  region: z.enum(["VN", "US"]),
  tz: z.string().max(64).optional(),
  windows: Windows,
  childFirstName: NameField,
  relationship: z.enum(RELATIONSHIPS),
});

/** The region fixes the call language (R65) and, for Vietnam, the time zone; a US parent needs one of the four US zones. */
function resolveRegion<B extends { lang?: "en" | "vi"; region: "VN" | "US"; tz?: string }>(b: B, ctx: z.RefinementCtx): B & { lang: "en" | "vi"; tz: string } {
  const lang = LANG_FOR_REGION[b.region];
  if (b.lang !== undefined && b.lang !== lang) {
    ctx.addIssue({ code: "custom", path: ["lang"], message: `calls for region ${b.region} are in ${lang}` });
    return z.NEVER;
  }
  if (b.region === "VN") {
    if (b.tz !== undefined && b.tz !== VN_TIME_ZONE) {
      ctx.addIssue({ code: "custom", path: ["tz"], message: `Vietnam uses ${VN_TIME_ZONE}` });
      return z.NEVER;
    }
    return { ...b, lang, tz: VN_TIME_ZONE };
  }
  if (!b.tz || !(US_TIME_ZONES as readonly string[]).includes(b.tz)) {
    ctx.addIssue({ code: "custom", path: ["tz"], message: `one of ${US_TIME_ZONES.join(", ")}` });
    return z.NEVER;
  }
  return { ...b, lang, tz: b.tz };
}

export const EnrollBody = EnrollFields.transform(resolveRegion);
/**
 * POST /rig/parent/enroll (the test rig, owner only): the sign-up fields without the access code (the owner secret stands in
 * for it). The route accepts only RIG_PARENT_NUMBER as the number.
 */
export const RigEnrollBody = EnrollFields.omit({ accessCode: true }).transform(resolveRegion);
export type EnrollInput = z.output<typeof EnrollBody>;

/** POST /api/judge. `confirm` is checked first on its own (400 `confirm`), so here it only has to be `true`. */
export const JudgeBody = z.object({
  accessCode: z.string(),
  phone: z.string().min(1).max(32),
  scenarioId: z.enum(JUDGE_SCENARIOS).optional(),
  confirm: z.literal(true),
  firstName: OptionalName,
});
export type JudgeInput = z.output<typeof JudgeBody>;

/** The fields that failed, never their values (a value may be a phone number). */
export const failedFields = (err: z.ZodError): string[] => [...new Set(err.issues.map((i) => String(i.path[0] ?? "body")))];

/** A JSON body as a plain object; anything else as an empty one. */
export const asObject = (body: unknown): Record<string, unknown> =>
  body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
