import { describe, expect, it } from "vitest";
import { isQuietHour, randomTimeInWindows, windowAt } from "../../src/schedule/windows.js";

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hourIn = (d: Date, tz: string) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric" }).format(d));

describe("quiet hours", () => {
  it("21:00 to 07:59 local is quiet, 08:00 to 20:59 is not", () => {
    expect(isQuietHour(new Date("2026-12-14T14:00:00Z"), "Asia/Ho_Chi_Minh")).toBe(true); // 21:00
    expect(isQuietHour(new Date("2026-12-14T13:59:00Z"), "Asia/Ho_Chi_Minh")).toBe(false); // 20:59
    expect(isQuietHour(new Date("2026-12-14T00:59:00Z"), "Asia/Ho_Chi_Minh")).toBe(true); // 07:59
    expect(isQuietHour(new Date("2026-12-14T01:00:00Z"), "Asia/Ho_Chi_Minh")).toBe(false); // 08:00
    expect(windowAt(new Date("2026-12-14T05:00:00Z"), "Asia/Ho_Chi_Minh")).toBe("afternoon"); // 12:00
  });
});

describe("randomTimeInWindows", () => {
  it("a drill planned at 20:30 Hanoi time never lands before 08:00 the next allowed day", () => {
    const from = new Date("2026-12-14T13:30:00Z"); // 20:30 in Hanoi
    for (let seed = 1; seed <= 200; seed++) {
      const at = randomTimeInWindows({ from, minDays: 0, maxDays: 1, windows: ["morning", "afternoon", "evening"], tz: "Asia/Ho_Chi_Minh", rng: mulberry32(seed) });
      expect(at.getTime()).toBeGreaterThanOrEqual(from.getTime());
      expect(isQuietHour(at, "Asia/Ho_Chi_Minh")).toBe(false);
    }
    // from 20:50 the rest of the evening is quiet: the first allowed slot is 08:00 next day
    for (let seed = 1; seed <= 200; seed++) {
      const at = randomTimeInWindows({ from: new Date("2026-12-14T13:50:00Z"), minDays: 0, maxDays: 1, windows: ["morning", "afternoon", "evening"], tz: "Asia/Ho_Chi_Minh", rng: mulberry32(seed) });
      expect(at.getTime()).toBeGreaterThanOrEqual(Date.parse("2026-12-15T01:00:00Z"));
    }
  });

  it("Los Angeles drill across the March DST change stays inside the window", () => {
    const from = new Date("2027-03-12T18:00:00Z"); // DST starts 2027-03-14
    const seen = new Set<string>();
    for (let seed = 1; seed <= 300; seed++) {
      const at = randomTimeInWindows({ from, minDays: 0, maxDays: 7, windows: ["morning"], tz: "America/Los_Angeles", rng: mulberry32(seed) });
      const h = hourIn(at, "America/Los_Angeles");
      expect(h).toBeGreaterThanOrEqual(8);
      expect(h).toBeLessThan(12);
      seen.add(at.toISOString().slice(0, 10));
    }
    // morning slots are all on the UTC date of the local day: both sides of the change (clocks go forward 2027-03-14) were reached
    expect([...seen].some((d) => d <= "2027-03-13")).toBe(true);
    expect([...seen].some((d) => d >= "2027-03-14")).toBe(true);
  });

  it("Chicago evening across the November fall-back stays 17:00-21:00 local, on both sides", () => {
    const from = new Date("2026-10-31T12:00:00Z"); // clocks go back 2026-11-01 07:00Z
    const seen = new Set<string>();
    for (let seed = 1; seed <= 300; seed++) {
      const at = randomTimeInWindows({ from, minDays: 0, maxDays: 4, windows: ["evening"], tz: "America/Chicago", rng: mulberry32(seed) });
      const h = hourIn(at, "America/Chicago");
      expect(h).toBeGreaterThanOrEqual(17);
      expect(h).toBeLessThan(21);
      expect(isQuietHour(at, "America/Chicago")).toBe(false);
      seen.add(at.toISOString().slice(0, 13));
    }
    // 17:00 CDT is 22:00Z (22Z is 16:00 and not allowed in CST); 20:00 CST is 02:00Z (02Z is 21:00 and quiet in CDT): both offsets occurred
    expect([...seen].some((d) => d.endsWith("T22"))).toBe(true);
    expect([...seen].some((d) => d.endsWith("T02"))).toBe(true);
  });

  it("the server clock in UTC does not shift windows", () => {
    const before = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      const from = new Date("2026-12-14T03:00:00Z"); // 22:00 the evening before in New York
      for (let seed = 1; seed <= 100; seed++) {
        const at = randomTimeInWindows({ from, minDays: 2, maxDays: 7, windows: ["evening"], tz: "America/New_York", rng: mulberry32(seed) });
        const h = hourIn(at, "America/New_York");
        expect(h).toBeGreaterThanOrEqual(17);
        expect(h).toBeLessThan(21);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it("slots are on 15-minute marks and an empty window list means any window", () => {
    const at = randomTimeInWindows({ from: new Date("2026-12-14T00:07:00Z"), minDays: 1, maxDays: 2, windows: [], tz: "America/Chicago", rng: () => 0.5 });
    expect(at.getTime() % (15 * 60_000)).toBe(0);
    expect(isQuietHour(at, "America/Chicago")).toBe(false);
  });
});
