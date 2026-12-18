import { describe, expect, it } from "vitest";
import { EnrollBody, JUDGE_SCENARIOS, LANG_FOR_REGION, MAX_NAME_LENGTH, US_TIME_ZONES, VN_TIME_ZONE } from "../../src/api/schemas.js";
import { CALL_IN_SCENARIOS } from "../../src/calls/call-in.js";
import { STOP_PHRASE } from "../../src/safety/lexicon.js";
import { RELATIONSHIPS } from "../../src/characters/prompts.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import * as web from "../../web/src/lib/fields.js";

// The web form keeps its own copies (it never bundles server code); these tests keep them equal to what the API accepts.
describe("the sign-up form and the call-in menu match what the server does", () => {
  it("the 9 relationship values, lowercase, in the API's order", () => {
    expect(web.RELATIONSHIPS.map((r) => r.value)).toEqual([...RELATIONSHIPS]);
  });

  it("the time zones and the name length", () => {
    expect(web.US_TIME_ZONES.map((z) => z.value)).toEqual([...US_TIME_ZONES]);
    expect(web.VN_TIME_ZONE).toBe(VN_TIME_ZONE);
    expect(web.MAX_NAME_LENGTH).toBe(MAX_NAME_LENGTH);
  });

  it("the judge scenarios, with the catalog's own titles, in the call-in menu's key order", () => {
    expect(web.JUDGE_SCENARIOS.map((s) => s.id)).toEqual([...JUDGE_SCENARIOS]);
    expect(web.JUDGE_SCENARIOS.map((s) => s.id)).toEqual([...CALL_IN_SCENARIOS.en]);
    for (const s of web.JUDGE_SCENARIOS) expect(scenarios.find((x) => x.id === s.id)?.title).toBe(s.title);
  });

  it("R65: the call language for each region", () => {
    expect(web.langForRegion("VN")).toBe(LANG_FOR_REGION.VN);
    expect(web.langForRegion("US")).toBe(LANG_FOR_REGION.US);
  });

  it("R67: the name rule accepts and refuses the same names as the API", () => {
    const body = (parentFirstName: string) => ({
      accessCode: "x", parentFirstName, parentPhone: "1", region: "VN", windows: ["morning"], childFirstName: "Lan", relationship: "son",
    });
    for (const name of ["Anne-Marie", "O'Brien", "D’Angelo Mary", "Nguyễn Thị Lan", "-Anne", "Anne--Marie", "O''Brien", "Lan2", "a b c d"]) {
      expect(web.isName(name), name).toBe(EnrollBody.safeParse(body(name)).success);
    }
  });

  it("R68: the stop phrase the pages quote is the one the calls teach", () => {
    expect(web.STOP_PHRASE).toEqual(STOP_PHRASE);
  });
});
