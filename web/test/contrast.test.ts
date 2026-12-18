import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Reads the tokens from styles.css itself, so a colour change that breaks WCAG AA fails here before any page is drawn.
const css = readFileSync(resolve(__dirname, "../src/styles.css"), "utf8");
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`token --${name} not found`);
  return m[1] as string;
};

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const lum = (hex: string): number => {
  const c = rgb(hex).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);
};
const ratio = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
const hue = (hex: string): { chroma: number; hue: number } => {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const c = max - min;
  if (c === 0) return { chroma: 0, hue: 0 };
  const h = max === r ? ((g - b) / c) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return { chroma: c, hue: (h * 60 + 360) % 360 };
};

describe("colour tokens meet WCAG AA (the Ink theme)", () => {
  const papers = ["paper", "paper-2", "paper-3"];

  it("body text on the page is at least 7:1, and text colours at least 4.5:1 on every paper", () => {
    expect(ratio(token("ink"), token("paper"))).toBeGreaterThanOrEqual(7);
    for (const s of papers) for (const t of ["ink", "ink-2", "muted", "teal"]) {
      expect(ratio(token(t), token(s)), `${t} on ${s}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("text on ink and on the teal tint is at least 4.5:1", () => {
    const pairs: [string, string][] = [["on-ink", "ink"], ["on-ink", "ink-2"], ["teal-ink", "teal-soft"], ["ink", "teal-soft"]];
    for (const [fg, bg] of pairs) expect(ratio(token(fg), token(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("control borders, the focus ring and the drawn call line are at least 3:1", () => {
    for (const s of papers) {
      for (const t of ["line-strong", "focus", "teal", "ink"]) expect(ratio(token(t), token(s)), `${t} on ${s}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("no red anywhere: every colour is hueless ink, near-white paper, or the one teal", () => {
    const all = [...new Set(css.match(/#[0-9a-fA-F]{6}\b/g) ?? [])];
    expect(all.length).toBeGreaterThan(5);
    for (const c of all) {
      const { chroma, hue: h } = hue(c);
      if (chroma <= 8) continue; // ink and paper
      expect(h >= 160 && h <= 200, `${c} is off the ink-and-teal palette (hue ${Math.round(h)})`).toBe(true);
    }
  });
});
