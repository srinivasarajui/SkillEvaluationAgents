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
    ["/admin/bank", "Bank builds"],
    ["/admin/bank?tab=drafts", "Bank builds"],
    ["/admin/bank?tab=coverage", "Bank builds"],
    ["/admin/bank?tab=steward", "Bank builds"],
    ["/admin/groups", "Cohorts and teams"],
    ["/admin/agents", "Assistants"],
    ["/admin/agents?mode=question_author", "Assistants"],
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
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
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

  test("a test page with sessions, a question with code and the dashboard with a live session fit without sideways scrolling", async ({ page, baseURL }) => {
    // clientWidth, not innerWidth: with mobile emulation the visual viewport grows to fit overflowing content.
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await signIn(page);
    // Cookie-authenticated JSON writes, like the app makes them.
    const post = async (path: string, data: unknown) => {
      const r = await page.request.post(path, { data, headers: { Origin: baseURL! } });
      expect(r.status(), `${path}: ${await r.text()}`).toBeLessThan(300);
      return r.json();
    };
    const suffix = Date.now().toString(36);
    const topic = await post("/api/admin/topics", { name: `Phone width ${suffix}` });
    await post("/api/admin/questions", {
      topic_id: topic.topic.id,
      type: "mcq_single",
      difficulty: 3,
      prompt: "What does this print?\n\n```js\nconst result = [1, 2, 3].map((value, index) => value * index).filter((n) => n > 0).reduce((a, b) => a + b, 0); console.log(result);\n```",
      options: ["`someVeryLongIdentifierThatDoesNotBreakNaturallyAndKeepsGoingAndGoingAndGoing`", "8", "5"],
      correct: 2,
    });
    const created = await post("/api/admin/tests", {
      title: `Phone width ${suffix}`,
      topics: [{ topic_id: topic.topic.id }],
      source_mode: "bank_only",
      question_types: ["mcq_single"],
      followups_enabled: false,
      duration_minutes: 5,
      max_questions: 1,
    });
    const testId = created.test.id as string;
    await post(`/api/admin/tests/${testId}/publish`, {});
    const invite = await post(`/api/admin/tests/${testId}/invitations`, { name: "Phone Person", email: `phone-${suffix}@example.com`, delivery: "link", notify: false });

    await page.goto(`/admin/tests/${testId}`);
    await expect(page.getByRole("link", { name: "Phone Person" })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.goto(new URL(invite.url as string).pathname + new URL(invite.url as string).hash);
    await page.getByRole("checkbox", { name: /I agree/ }).click();
    await page.getByRole("button", { name: "Start the assessment" }).click();
    const heading = page.getByRole("heading", { level: 1, name: "Question 1" });
    await expect(heading).toBeVisible();
    // The first question opens at the top with focus on its heading, not at the intro's scroll position.
    await expect(heading).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.locator("pre")).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
    await expect(page.getByRole("button", { name: "End test" })).toBeInViewport();

    // The dashboard with a live session (and its tables) still fits: the tables scroll inside their own box.
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Live sessions" })).toBeVisible();
    await expect(page.getByText("Phone Person").first()).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
});
