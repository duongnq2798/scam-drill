import { describe, expect, it } from "vitest";
import { emptySignUp, isName, langForRegion, toEnrollBody, validateSignUp, type SignUpValues } from "../src/lib/fields";

const good: SignUpValues = {
  ...emptySignUp(),
  accessCode: "e2e-access-code-123",
  parentFirstName: "Nguyễn Thị Lan",
  parentPhone: "0912 345 678",
  region: "VN",
  windows: ["morning"],
  childFirstName: "Dương",
  relationship: "son",
};

describe("validateSignUp", () => {
  it("accepts a complete Vietnam sign-up with a three-word Vietnamese name", () => {
    expect(validateSignUp(good)).toEqual({});
  });

  it("names every missing field of an empty form", () => {
    expect(Object.keys(validateSignUp(emptySignUp())).sort()).toEqual(
      ["accessCode", "childFirstName", "parentFirstName", "parentPhone", "region", "relationship", "windows"].sort(),
    );
  });

  it("refuses names that are not one to three words of letters", () => {
    for (const bad of ["Lan2", "the IRS about your taxes", "Anna Maria Lan Thi", "<b>", "a;b", "x".repeat(31)]) {
      expect(validateSignUp({ ...good, parentFirstName: bad }).parentFirstName, bad).toBeTruthy();
      expect(validateSignUp({ ...good, childFirstName: bad }).childFirstName, bad).toBeTruthy();
    }
    expect(validateSignUp({ ...good, parentFirstName: "  Mary   Ann  " })).toEqual({});
  });

  it("R67: a hyphen or an apostrophe may join letters inside a name", () => {
    for (const ok of ["Anne-Marie", "O'Brien", "D’Angelo Mary"]) expect(isName(ok), ok).toBe(true);
    for (const bad of ["-Anne", "Anne-", "Anne--Marie", "O''Brien", "'", "Anne - Marie"]) expect(isName(bad), bad).toBe(false);
  });

  it("a US parent needs one of the four US time zones; Vietnam needs none", () => {
    const us: SignUpValues = { ...good, region: "US", parentPhone: "201 555 0123" };
    expect(validateSignUp(us).tz).toBe("Choose your parent’s time zone.");
    expect(validateSignUp({ ...us, tz: "Europe/London" }).tz).toBeTruthy();
    expect(validateSignUp({ ...us, tz: "America/Chicago" })).toEqual({});
    expect(validateSignUp({ ...good, tz: "" })).toEqual({});
  });

  it("needs at least one call window and a relationship from the list", () => {
    expect(validateSignUp({ ...good, windows: [] }).windows).toBe("Pick at least one time of day.");
    expect(validateSignUp({ ...good, relationship: "Son" }).relationship).toBeTruthy();
    expect(validateSignUp({ ...good, relationship: "mother" }).relationship).toBeTruthy();
  });

  it("builds the API body: trimmed names, Vietnam's own time zone, windows in day order", () => {
    expect(toEnrollBody({ ...good, parentFirstName: " Nguyễn  Thị Lan ", windows: ["evening", "morning"] })).toEqual({
      accessCode: "e2e-access-code-123",
      parentFirstName: "Nguyễn Thị Lan",
      parentPhone: "0912 345 678",
      lang: "vi",
      region: "VN",
      tz: "Asia/Ho_Chi_Minh",
      windows: ["morning", "evening"],
      childFirstName: "Dương",
      relationship: "son",
    });
    expect(toEnrollBody({ ...good, region: "US", tz: "America/Denver" })).toMatchObject({ tz: "America/Denver", lang: "en" });
  });

  it("R65: the call language follows the region, never a separate choice", () => {
    expect(langForRegion("VN")).toBe("vi");
    expect(langForRegion("US")).toBe("en");
    expect("lang" in emptySignUp()).toBe(false);
  });
});
