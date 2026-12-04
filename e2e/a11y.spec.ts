import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { expectAccessible, signIn } from "./helpers";

/** axe-core WCAG 2.2 AA checks on the main entry points, in light and dark colour schemes. */
for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} scheme`, () => {
    test.use({ colorScheme });

    test("sign-in page", async ({ page }) => {
      await page.goto("/login");
      await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
      await expectAccessible(page, "/login");
    });

    test("test-taker intro", async ({ page }) => {
      // The seeded invitation for Asha (scripts/seed.mjs derives its token the same way).
      const token = createHash("sha256").update("ardhamaindha-local-sample-asha").digest("base64url");
      await page.goto(`/take#${token}`);
      await expect(page.getByRole("heading", { level: 1, name: "Hello Asha Employee" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Start the assessment" })).toBeVisible();
      await expectAccessible(page, "/take (intro)");
    });

    test("test-taker unknown link", async ({ page }) => {
      await page.goto("/take#not-a-real-token-0000000000000000000000000");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectAccessible(page, "/take (bad link)");
    });

    test("staff dashboard", async ({ page }) => {
      await signIn(page);
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      await expectAccessible(page, "/admin");
    });
  });
}

test("every staff page and My tests", async ({ page, browser, baseURL }) => {
  await signIn(page);
  for (const [path, heading] of [
    ["/admin/tests", "Tests"],
    ["/admin/questions", "Question bank"],
    ["/admin/topics", "Topics"],
    ["/admin/people", "Test takers"],
    ["/admin/users", "Users"],
    ["/admin/roles", "Roles"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.locator("[role=status]", { hasText: /Loading/ })).toHaveCount(0);
    await expectAccessible(page, path);
  }

  const ctx = await browser.newContext({ baseURL });
  const asha = await ctx.newPage();
  await asha.goto("/login");
  await asha.getByLabel("Username or email").fill("asha");
  await asha.getByLabel("Password").fill("ardhamaindha-asha");
  await asha.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(asha).toHaveURL(/\/me$/);
  await expect(asha.getByText("Sample: JavaScript and SQL basics")).toBeVisible();
  await expectAccessible(asha, "/me");
  await ctx.close();
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true });

  test("sign-in, the test-taker intro and the dashboard fit without sideways scrolling", async ({ page }) => {
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.goto("/login");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    await fits();
    const token = createHash("sha256").update("ardhamaindha-local-sample-asha").digest("base64url");
    await page.goto(`/take#${token}`);
    await expect(page.getByRole("button", { name: "Start the assessment" })).toBeVisible();
    await fits();
    await signIn(page);
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await fits();
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Tests" })).toBeVisible();
  });
});
