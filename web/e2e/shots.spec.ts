import { expect, test, type Page } from "@playwright/test";
import { readSeed } from "./seed";

// Screenshots for the reviewer: SHOTS=<folder> npm run e2e -- shots. Skipped otherwise.
const dir = process.env.SHOTS;
test.skip(!dir, "set SHOTS=<folder> to take the review screenshots");

const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
];

async function shoot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  // The pill nav is sticky: from the top, a full-page shot shows it once, where it sits.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}

test("review screenshots", async ({ page }) => {
  const seed = readSeed();
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w.width, height: w.height });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shoot(page, `home-${w.name}`);

    await page.goto("/sign-up");
    await shoot(page, `signup-${w.name}`);
    await page.getByRole("button", { name: "Sign up" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await shoot(page, `signup-errors-${w.name}`);

    await page.goto(seed.familyPath);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shoot(page, `family-${w.name}`);
    await page.goto(seed.waitingPath);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Stop all practice calls" }).click();
    await shoot(page, `family-waiting-confirm-${w.name}`);

    await page.goto(seed.judgeDonePath);
    await expect(page.getByText("You started to go along")).toBeVisible();
    await shoot(page, `judge-done-${w.name}`);
  }
  // Live states: a fresh sign-up's private link, and the judge call-in box with the number from config.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/sign-up");
  await page.getByLabel("Access code").fill(seed.accessCode);
  const parent = page.getByRole("group", { name: "Your parent", exact: true });
  await parent.getByLabel("First name (up to 3 words)").fill("Trần Thị Bích");
  await parent.getByRole("radio", { name: "United States" }).check();
  await parent.getByLabel("Phone number").fill("(201) 555-0161");
  await parent.getByLabel("Time zone").selectOption("America/Chicago");
  await parent.getByRole("checkbox", { name: /Afternoon/ }).check();
  const you = page.getByRole("group", { name: "You", exact: true });
  await you.getByLabel("First name (up to 3 words)").fill("Minh");
  await you.getByLabel("You are their").selectOption("granddaughter");
  await shoot(page, "signup-filled-us-1440");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("heading", { name: "Your private family page" })).toBeVisible();
  await shoot(page, "signup-done-1440");
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "signup-done-390");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const box = page.getByRole("region", { name: "Try a practice call on your own phone" });
  await expect(box.getByRole("link", { name: "+1 (540) 426-0445" })).toBeVisible();
  await box.scrollIntoViewIfNeeded();
  await shoot(page, "home-call-in-1440");
  await page.setViewportSize({ width: 390, height: 844 });
  await box.scrollIntoViewIfNeeded();
  await shoot(page, "home-call-in-390");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(seed.stopPath);
  await page.getByRole("button", { name: "Stop all practice calls" }).click();
  await page.getByRole("button", { name: "Yes, stop all calls" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Practice calls are stopped" })).toBeVisible();
  await shoot(page, "family-stopped-1440");
  await page.goto("/family/" + "x".repeat(43));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await shoot(page, "family-not-found-1440");
});
