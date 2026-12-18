import { getExampleNumber, type CountryCode } from "libphonenumber-js/max";
import examples from "libphonenumber-js/examples.mobile.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { checkPhone, codeMatches, phoneHash } from "../src/phone.js";

const ex = (c: CountryCode) => getExampleNumber(c, examples)!;
const US = ["US", "CA"] as const;

describe("checkPhone", () => {
  it("normalises a US number typed with spaces, brackets and dashes to E.164", () => {
    const n = ex("US");
    const typed = n.formatNational(); // e.g. "(201) 555-0123"
    expect(checkPhone({ number: typed, country: "US", allowed: US, refused: [] })).toEqual({ ok: true, e164: n.number });
  });
  it("accepts a Canadian number when CA is allowed", () => {
    expect(checkPhone({ number: ex("CA").number, country: "CA", allowed: US, refused: [] })).toEqual({ ok: true, e164: ex("CA").number });
  });
  it("refuses a +1 Caribbean number (shares +1 with the US) as country", () => {
    expect(checkPhone({ number: ex("JM").number, country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "country" });
  });
  it("refuses a country not on the list, and an unknown country code", () => {
    expect(checkPhone({ number: ex("GB").number, country: "GB", allowed: US, refused: [] })).toEqual({ ok: false, reason: "country" });
    expect(checkPhone({ number: "123", country: "ZZ", allowed: US, refused: [] })).toEqual({ ok: false, reason: "country" });
  });
  it("refuses toll-free and premium-rate numbers as bad_number", () => {
    expect(checkPhone({ number: "+18005550123", country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "bad_number" });
    expect(checkPhone({ number: "+19005550123", country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "bad_number" });
  });
  it("refuses numbers the library knows are valid but toll-free or premium-rate (proves the type filter)", () => {
    // Found with the library: isValid() is true and getType() is TOLL_FREE / PREMIUM_RATE, so only the type check refuses them.
    expect(checkPhone({ number: "+18005550100", country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "bad_number" });
    expect(checkPhone({ number: "+19005550100", country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "bad_number" });
  });
  it("refuses garbage, an over-long string, and a refused number", () => {
    expect(checkPhone({ number: "call me", country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "bad_number" });
    expect(checkPhone({ number: "1".repeat(40), country: "US", allowed: US, refused: [] })).toEqual({ ok: false, reason: "bad_number" });
    expect(checkPhone({ number: ex("US").number, country: "US", allowed: US, refused: [ex("US").number] })).toEqual({ ok: false, reason: "bad_number" });
  });
});

describe("phoneHash, codeMatches", () => {
  it("phoneHash is stable per secret and never contains the digits", () => {
    const h = phoneHash("s".repeat(32), "+12015550123");
    expect(h).toBe(phoneHash("s".repeat(32), "+12015550123"));
    expect(h).not.toBe(phoneHash("t".repeat(32), "+12015550123"));
    expect(h).not.toContain("2015550123");
  });
  it("codeMatches compares exactly, including length", () => {
    expect(codeMatches("abcdefghijkl", "abcdefghijkl")).toBe(true);
    expect(codeMatches("abcdefghijk", "abcdefghijkl")).toBe(false);
    expect(codeMatches("", "abcdefghijkl")).toBe(false);
  });
});
