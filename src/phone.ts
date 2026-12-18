import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isSupportedCountry, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

export type PhoneCheck = { ok: true; e164: string } | { ok: false; reason: "bad_number" | "country" };

/** Types a callable phone can be: never premium-rate, shared-cost, toll-free, VoIP or personal numbers. */
const CALLABLE = new Set(["MOBILE", "FIXED_LINE", "FIXED_LINE_OR_MOBILE"]);

/** Parses what the judge typed for the chosen country; E.164 only for an allowed region and a callable type. */
export function checkPhone(i: { number: string; country: string; allowed: readonly string[]; refused: readonly string[] }): PhoneCheck {
  const country = i.country.trim().toUpperCase();
  if (!isSupportedCountry(country) || !i.allowed.includes(country)) return { ok: false, reason: "country" };
  if (i.number.length > 32) return { ok: false, reason: "bad_number" };
  const p = parsePhoneNumberFromString(i.number, country as CountryCode);
  if (!p || !p.isValid()) return { ok: false, reason: "bad_number" };
  if (!p.country || !i.allowed.includes(p.country)) return { ok: false, reason: "country" };
  if (!CALLABLE.has(p.getType() ?? "")) return { ok: false, reason: "bad_number" };
  if (i.refused.includes(p.number)) return { ok: false, reason: "bad_number" };
  return { ok: true, e164: p.number };
}

/** The only form of the number kept past the run (one active enrollment per phone, opt-out): an HMAC, never reversible without the secret. */
export const phoneHash = (secret: string, e164: string): string => createHmac("sha256", secret).update(`phone:${e164}`).digest("base64url");

/** Constant time over equal-length digests, so neither the code nor its length leaks through timing. */
export function codeMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return given.length > 0 && timingSafeEqual(a, b);
}
