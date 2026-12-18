import { describe, expect, it } from "vitest";
import { ConcurrencyCap, TokenBuckets } from "../../src/web/rate-limit.js";

describe("TokenBuckets", () => {
  it("allows the capacity, refuses the next, and refills with time", () => {
    let t = 0;
    const b = new TokenBuckets({ capacity: 2, refillPerSec: 1, now: () => t });
    expect([b.take("k"), b.take("k"), b.take("k")]).toEqual([true, true, false]);
    expect(b.take("other")).toBe(true);
    t = 1000;
    expect(b.take("k")).toBe(true);
    expect(b.take("k")).toBe(false);
  });
});

describe("ConcurrencyCap", () => {
  it("caps per key and in total, and release is idempotent", () => {
    const c = new ConcurrencyCap({ perKey: 1, total: 2 });
    const a = c.acquire("a");
    expect(a).not.toBeNull();
    expect(c.acquire("a")).toBeNull();
    expect(c.acquire("b")).not.toBeNull();
    expect(c.acquire("c")).toBeNull();
    a!();
    a!();
    expect(c.acquire("c")).not.toBeNull();
  });
});
