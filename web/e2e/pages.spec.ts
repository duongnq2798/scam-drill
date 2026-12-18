import { expect, test } from "@playwright/test";
import { readSeed } from "./seed";

test("sign-up shows the private link", async ({ page }) => {
  const seed = readSeed();
  await page.goto("/sign-up");
  await page.getByLabel("Access code").fill(seed.accessCode);
  const parent = page.getByRole("group", { name: "Your parent", exact: true });
  await parent.getByLabel("First name (up to 3 words)").fill("Nguyễn Thị Mai");
  await parent.getByLabel("Phone number").fill("0912 345 679");
  await parent.getByRole("radio", { name: "Vietnam", exact: true }).check();
  await expect(parent.getByText("Calls will be in Vietnamese.")).toBeVisible();
  await expect(page.getByRole("radio", { name: /Vietnamese|English/ })).toHaveCount(0);
  await parent.getByRole("checkbox", { name: /Morning/ }).check();
  const you = page.getByRole("group", { name: "You", exact: true });
  await you.getByLabel("First name (up to 3 words)").fill("Dương");
  await you.getByLabel("You are their").selectOption("son");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/enroll") && r.method() === "POST");
  await page.getByRole("button", { name: "Sign up" }).click();
  const body = (await sent).postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ relationship: "son", region: "VN", lang: "vi", tz: "Asia/Ho_Chi_Minh", windows: ["morning"] });

  await expect(page.getByRole("heading", { name: "Your private family page" })).toBeFocused();
  const link = page.getByRole("link", { name: /\/family\/[A-Za-z0-9_-]{43}$/ });
  await expect(link).toBeVisible();
  await expect(page.getByText("Bookmark this page")).toBeVisible();
  await link.click();
  await expect(page.getByRole("heading", { level: 1, name: "Nguyễn Thị Mai’s practice calls" })).toBeVisible();
  await expect(page.getByText("Waiting for Nguyễn Thị Mai to say yes")).toBeVisible();
});

test("the home page's stop promise is the rule the calls follow (R60, R66)", async ({ page }) => {
  await page.goto("/");
  // Design v2: the stop phrase is set large (concept B); the rule it follows is the line under it.
  const promise = page.getByRole("region", { name: /Stop the drill/ });
  await expect(promise.getByRole("heading", { level: 2 })).toContainText("Stop the drill.");
  await expect(promise.getByRole("heading", { level: 2 }).locator('[lang="vi"]')).toHaveText("Dừng tập.");
  await expect(promise).toContainText("“stop the drill”");
  await expect(promise.locator('p [lang="vi"]')).toHaveText("dừng tập");
  await expect(promise).toContainText("practice calls pause until you resume them on your family page");
  // owner fix: the two cases where the phrase does not opt the number out, and "say", never tone
  await expect(promise).toContainText("once your parent has said yes, saying it only practises the phrase");
  await expect(promise).toContainText("on a judge’s test call, it ends that call only");
  await expect(promise).toContainText("If they say they are scared or upset");
  await expect(promise).not.toContainText("sound");
  await expect(promise).toContainText("Telling the caller to stop or go away counts as saying no");
  await expect(page.getByText(/where they live and the times of day/)).toBeVisible();
  // round 2 M1: a refusal before the pitch has no clear result, so only one once the pitch starts is a pass
  await expect(page.getByText("If your parent refuses or hangs up once the pitch starts, that is a pass.", { exact: false })).toBeVisible();
});

test("family page shows a report from a seeded drill", async ({ page }) => {
  const seed = readSeed();
  await page.goto(seed.familyPath);
  await expect(page.getByRole("heading", { level: 1, name: "Lan’s practice calls" })).toBeVisible();
  await expect(page.getByText("A practice call will come this week.")).toBeVisible();
  await expect(page.getByText(seed.expect.tellParent)).toBeVisible();
  const report = page.getByRole("article").filter({ hasText: seed.expect.scenarioTitle });
  await expect(report.getByText("Went along, then the coach stepped in")).toBeVisible();
  await expect(report.getByText(seed.expect.noticed)).toBeVisible();
  await expect(report.getByText(seed.expect.missed)).toBeVisible();
  await expect(report.getByText(seed.expect.tip)).toBeVisible();
  await expect(page.getByText("We could not confirm this call was answered")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop all practice calls" })).toBeVisible();
});

test("judges call in: the number from config, the code ready, what to press, and no form that rings them", async ({ page }) => {
  const judgePosts: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/judge") && r.method() === "POST") judgePosts.push(r.url());
  });
  await page.goto("/");
  const box = page.getByRole("region", { name: "Try a practice call on your own phone" });
  await expect(box.getByRole("link", { name: "+1 (540) 426-0445" })).toHaveAttribute("href", "tel:+15404260445");
  await expect(box.getByText("Have the access code ready.")).toBeVisible();
  await expect(box.getByText(/Type the access code, then press #/)).toBeVisible();
  await expect(box.getByText(/or 0 for a surprise/)).toBeVisible();
  await expect(box.getByText("Calling in with the code is your yes; we never call you.", { exact: false })).toBeVisible();
  await expect(box.getByRole("textbox")).toHaveCount(0);
  await expect(box.getByRole("button")).toHaveCount(0);
  expect(judgePosts).toEqual([]);
});

test("the stop button asks first, then stops every practice call", async ({ page }) => {
  const seed = readSeed();
  await page.goto(seed.stopPath);
  await page.getByRole("button", { name: "Stop all practice calls" }).click();
  const confirm = page.getByRole("group", { name: /Stop all practice calls for Hoa\?/ });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Keep them" }).click();
  await expect(page.getByRole("button", { name: "Stop all practice calls" })).toBeFocused();
  await page.getByRole("button", { name: "Stop all practice calls" }).click();
  await page.getByRole("button", { name: "Yes, stop all calls" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Practice calls are stopped" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Practice calls are stopped.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop all practice calls" })).toHaveCount(0);
});

test("paused practice calls say why, and resuming turns them back on (R66)", async ({ page }) => {
  const seed = readSeed();
  await page.goto(seed.pausedPath);
  await expect(page.getByRole("heading", { name: "Practice calls are paused" })).toBeVisible();
  await expect(page.getByText(/Thu said they were scared or upset on the last practice call/)).toBeVisible();
  await expect(page.getByText(/at least two days after you resume and at least a week after the last one/)).toBeVisible();
  await page.getByRole("button", { name: "Resume practice calls" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Practice calls are on again." })).toBeVisible();
  // owner fix N2: the page is read again from the server after the resume
  await expect(page.getByRole("heading", { name: "Thu said yes" })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Thu said yes" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume practice calls" })).toHaveCount(0);
});

test("the judge run page shows the report in the judge's own words", async ({ page }) => {
  const seed = readSeed();
  await page.goto(seed.judgeDonePath);
  await expect(page.getByRole("heading", { level: 1, name: "Your practice call" })).toBeVisible();
  await expect(page.getByText("You started to go along, so the coach stepped in.")).toBeVisible();
  // The rule is the scenario's own coach rule, from the API (R59).
  await expect(page.getByText("Your bank will never ask you to read out a code or your full card number.")).toBeVisible();
  await expect(page.getByText(/your parent/i)).toHaveCount(0);
  await expect(page.getByText(/Please tell/)).toHaveCount(0);
});

test("no page scrolls sideways at 320 px, at 360 px, or with text at 200%", async ({ page }) => {
  const seed = readSeed();
  const paths = ["/", "/sign-up", seed.familyPath, seed.judgeDonePath];
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 780 });
    for (const path of paths) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await sideways(), `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
  // WCAG 1.4.4: text at twice its size (the root font size), on a 640 px window (a 1280 px screen zoomed to 200%).
  await page.setViewportSize({ width: 640, height: 780 });
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await sideways(), `${path} with text at 200%`).toBeLessThanOrEqual(0);
  }
});

test("the home page asks nothing of another host, and the call-in number is in the first phone screen", async ({ page }) => {
  const elsewhere: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["127.0.0.1", "localhost"].includes(u.hostname) && !u.protocol.startsWith("data")) elsewhere.push(r.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const number = page.getByRole("link", { name: "+1 (540) 426-0445" });
  await expect(number).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  expect(elsewhere).toEqual([]);
  // Every mock on the page says it is an example.
  await expect(page.getByText("Example", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Example family page", { exact: true })).toBeVisible();
});

test("reduced motion: nothing on the page animates", async ({ page }) => {
  const seed = readSeed();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length), "home").toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(seed.waitingPath);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test("pages with data load without moving the layout", async ({ page }) => {
  const seed = readSeed();
  await page.addInitScript(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
        if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  for (const path of ["/", "/sign-up", seed.familyPath, seed.judgeDonePath]) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForTimeout(400);
      const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
      expect(cls, `${path} at ${width}px`).toBeLessThan(0.01);
    }
  }
});
