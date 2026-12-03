import { expect, test, type Page } from "@playwright/test";
import { networkSettled, register, watchErrors } from "./session";

async function checkHistory(page: Page, path: string, ids: string[]) {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 640 });
    for (const theme of ["light", "dark"]) {
      for (const id of ids) {
        await test.step(`${width}px ${theme} #${id}`, async () => {
          await page.goto(path);
          const picker = page.locator(".q-depth-section-picker");
          await expect(picker).toBeVisible();
          // Deterministic CI reflow stress, not a substitute for the native
          // Firefox 200% text-only / Chrome 400% acceptance checks.
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
            document.documentElement.style.fontSize = "32px";
          }, theme);
          const summary = picker.locator("summary");
          const height = await summary.evaluate((element) => element.getBoundingClientRect().height);
          await summary.click();
          const link = picker.locator(`a[href="#${id}"]`);
          await link.click();
          await expect(page).toHaveURL(new RegExp(`#${id}$`));
          await expect(link).toHaveAttribute("aria-current", "location");
          await expect(picker).not.toHaveAttribute("open", "");
          const target = page.locator(`[id="${id}"]`);
          const pointerTop = await target.evaluate((element) => element.getBoundingClientRect().top);
          // A changing current label must not resize the page above the saved
          // scroll position; Firefox otherwise anchors the wrong restored top.
          expect(await summary.evaluate((element) => element.getBoundingClientRect().height)).toBeCloseTo(height, 0);

          await page.goBack();
          await expect.poll(() => page.evaluate(() => location.hash)).toBe("");
          await page.goForward();
          await expect(page).toHaveURL(new RegExp(`#${id}$`));
          await expect(link).toHaveAttribute("aria-current", "location");
          await expect.poll(async () => Math.abs(await target.evaluate((element) => element.getBoundingClientRect().top) - pointerTop)).toBeLessThanOrEqual(1);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        });
      }
    }
  }
}

test("Quiet Design restores section headings without picker layout shifts", async ({ page }) => {
  test.skip(process.env.STEWARD_WORKSPACE_SHELL !== "quiet", "Requires an explicitly opted-in Quiet web process; legacy stays the default.");
  const errors = watchErrors(page);
  await register(page);
  await checkHistory(page, "/app/design", ["controls", "states", "density", "motion"]);
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("Quiet Account restores both the section and its current label", async ({ page }) => {
  test.skip(process.env.STEWARD_WORKSPACE_SHELL !== "quiet", "Requires an explicitly opted-in Quiet web process; legacy stays the default.");
  const errors = watchErrors(page);
  await register(page);
  await checkHistory(page, "/app/account", ["export", "language"]);
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("Quiet privacy restores section headings without picker layout shifts", async ({ page }) => {
  test.skip(process.env.STEWARD_WORKSPACE_SHELL !== "quiet", "Requires an explicitly opted-in Quiet web process; legacy stays the default.");
  const errors = watchErrors(page);
  await register(page);
  const response = await page.request.get("/api/v1/auth/me");
  expect(response.ok()).toBe(true);
  const me = await response.json() as { memberships: { organizationId: string }[] };
  await checkHistory(page, `/app/org/${me.memberships[0]!.organizationId}/privacy`, ["processors", "danger"]);
  await networkSettled(page);
  expect(errors).toEqual([]);
});

test("Quiet Settings preserves section history alignment", async ({ page }) => {
  test.skip(process.env.STEWARD_WORKSPACE_SHELL !== "quiet", "Requires an explicitly opted-in Quiet web process; legacy stays the default.");
  const errors = watchErrors(page);
  await register(page);
  const response = await page.request.get("/api/v1/auth/me");
  expect(response.ok()).toBe(true);
  const me = await response.json() as { memberships: { organizationId: string }[] };
  const created = await page.request.post(`/api/v1/orgs/${me.memberships[0]!.organizationId}/companies`, {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Quiet section history", autonomyLevel: 1 },
  });
  expect(created.ok()).toBe(true);
  const { company } = await created.json() as { company: { id: string } };
  await checkHistory(page, `/app/c/${company.id}/settings`, ["routing", "controls"]);
  await networkSettled(page);
  expect(errors).toEqual([]);
});
