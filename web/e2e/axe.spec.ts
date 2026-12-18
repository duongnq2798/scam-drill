import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readSeed } from "./seed";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

async function violations(page: Page): Promise<string[]> {
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test("axe finds no violations on all four pages at 1440, 768 and 390", async ({ page }) => {
  const seed = readSeed();
  const pages = [
    { path: "/", ready: "Try a practice call on your own phone" },
    { path: "/sign-up", ready: "Sign up a parent" },
    { path: seed.familyPath, ready: "Lan’s practice calls" },
    { path: seed.judgeDonePath, ready: "Your practice call" },
  ];
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const p of pages) {
      await page.goto(p.path);
      await expect(page.getByRole("heading", { name: p.ready }).first()).toBeVisible();
      expect(await violations(page), `${p.path} at ${width}px`).toEqual([]);
    }
  }
  // States reached by acting: the sign-up form with its errors shown, and the stop confirm step.
  await page.goto("/sign-up");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  expect(await violations(page), "sign-up errors").toEqual([]);
  await page.goto(seed.waitingPath);
  await page.getByRole("button", { name: "Stop all practice calls" }).click();
  await expect(page.getByRole("button", { name: "Keep them" })).toBeVisible();
  expect(await violations(page), "stop confirm").toEqual([]);
  await page.goto(seed.pausedPath);
  await expect(page.getByRole("heading", { name: "Practice calls are paused" })).toBeVisible();
  expect(await violations(page), "paused").toEqual([]);
});
