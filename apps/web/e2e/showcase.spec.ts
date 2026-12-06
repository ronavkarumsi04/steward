import { test, expect, type Page } from "@playwright/test";
import { watchErrors, networkSettled } from "./session";

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test("the homepage opens directly into the company and keeps entry invitation-only", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/A company\s*in motion\.\s*You, in control\./);
  await expect(page.locator("[data-scene-state]")).toBeVisible();
  await expect(page.locator('a[href="/register"], a[href*="experience=story"], a[href*="checkout"], a[href*="buy.stripe.com"]')).toHaveCount(0);
  await expect(page.getByText("Invitation-only. Human-led setup.")).toBeVisible();
  await page.getByRole("link", { name: "Request access" }).first().click();
  await expect(page).toHaveURL(/\/pilot\/waitlist$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Request a pilot invitation|The waitlist is temporarily unavailable/);
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("agent selection works by pointer and keyboard", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  const team = page.getByRole("group", { name: "Explore your agent team" });
  await expect(team.getByRole("button", { name: "Research" })).toHaveAttribute("aria-pressed", "true");
  await team.getByRole("button", { name: "Sales" }).click();
  await expect(page.getByRole("region", { name: "Selected agent role" })).toContainText("Prepare customer outreach");
  const engineering = team.getByRole("button", { name: "Engineering" });
  await engineering.focus();
  await page.keyboard.press("Enter");
  await expect(engineering).toHaveAttribute("aria-pressed", "true");
  await expect(team.getByRole("button", { name: "Sales" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: "Selected agent role" })).toContainText("Plan a product improvement");
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("the illustrative record requires an explicit decision and keeps it when revisited", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  const workflow = page.locator("#how-it-works");
  await workflow.scrollIntoViewIfNeeded();
  await workflow.getByRole("button", { name: "4 Inspect", exact: true }).click();
  await expect(workflow.getByText("No decision recorded", { exact: true })).toBeVisible();
  await workflow.getByRole("button", { name: "Review the approval", exact: true }).click();
  await workflow.getByRole("button", { name: "Approve example", exact: true }).click();
  await expect(workflow.getByText("Example decision recorded", { exact: true })).toBeVisible();
  await workflow.getByRole("button", { name: "3 Decide", exact: true }).click();
  await expect(workflow.getByText("Your decision is on record.", { exact: true })).toBeVisible();
  await expect(workflow.getByRole("button", { name: "Approve example" })).toHaveCount(0);
  await workflow.getByRole("button", { name: "Inspect the record" }).click();
  await workflow.getByRole("button", { name: "Start again" }).click();
  await workflow.getByRole("button", { name: "4 Inspect", exact: true }).click();
  await expect(workflow.getByText("No decision recorded", { exact: true })).toBeVisible();
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("on a phone the live company is in the first fold without sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
  await expect(page.locator("[data-scene-state]")).toBeInViewport();
  await expect(page.getByRole("link", { name: "Request access" }).first()).toBeInViewport();
  expect(await overflow(page)).toBe(0);
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("without JavaScript the fallback, access links and evidence stay readable at all widths", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  const errors = watchErrors(page, { expect: [{ method: "GET", path: /^\/_next\/static\/.*\.js$/, reason: "csp" }] });
  try {
    await page.goto("/");
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("[data-scene-state] > svg")).toBeVisible();
      const header = page.getByRole("banner");
      await expect(header.getByRole("link", { name: "Request access" })).toBeInViewport();
      await expect(header.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
      await expect(page.getByText(/Enable JavaScript to step through this illustration/)).toBeVisible();
      await expect(page.getByText("No real actions", { exact: true })).toBeVisible();
      expect(await overflow(page)).toBe(0);
    }
    await networkSettled(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
