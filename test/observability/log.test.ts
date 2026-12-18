import { describe, expect, it } from "vitest";
import { maskPhone } from "../../src/observability/log.js";

describe("maskPhone", () => {
  it("keeps only the last four digits", () => {
    expect(maskPhone("+84900000000")).toBe("***0000");
  });
  it("leaves browser client identities readable", () => {
    expect(maskPhone("client:demo-minh")).toBe("client:demo-minh");
  });
  it("handles empty and short values", () => {
    expect(maskPhone(undefined)).toBe("");
    expect(maskPhone("123")).toBe("***");
  });
});
