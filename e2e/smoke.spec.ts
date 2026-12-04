import { expect, test } from "@playwright/test";
import { expectAccessible, signIn } from "./helpers";

/**
 * The main path, end to end, against the offline dev server with the mock agents:
 * the seeded admin signs in, creates and publishes a test, invites a link-only candidate,
 * the candidate takes it in a separate browser context, and the admin opens the result.
 */
test("admin creates a test, a candidate takes it by link, the admin opens the result", async ({ page, browser, baseURL }) => {
  const title = `Smoke test ${Date.now()}`;
  const candidate = { name: "Casey Candidate", email: `casey+${Date.now()}@example.com` };

  // --- Admin: sign in, create and publish a test.
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.getByRole("link", { name: "Tests" }).first().click();
  await page.getByRole("link", { name: /New test/ }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByRole("checkbox", { name: "JavaScript", exact: true }).click();
  await page.getByLabel("Time limit (minutes)").fill("10");
  await page.getByLabel("Maximum questions").fill("4");
  await expectAccessible(page, "/admin/tests/new");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(title) })).toBeVisible();

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Published");

  // --- Invite a candidate by private link only.
  await page.getByLabel("Name").fill(candidate.name);
  await page.getByLabel("Email", { exact: true }).fill(candidate.email);
  await page.getByRole("radio", { name: "Candidate (hiring)" }).click();
  await page.getByRole("radio", { name: "Private link only" }).click();
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const link = await page.getByRole("textbox", { name: "Private test link" }).inputValue();
  expect(link).toMatch(/\/take#.+/);

  // --- Candidate: a separate browser context (no shared cookies).
  const takerContext = await browser.newContext({ baseURL });
  const taker = await takerContext.newPage();
  await taker.goto(new URL(link).pathname + new URL(link).hash);
  await expect(taker.getByRole("heading", { level: 1, name: `Hello ${candidate.name}` })).toBeVisible();
  await expectAccessible(taker, "/take (intro)");
  // Hiring tests default to Browser proctoring: the notice needs the person's agreement before Start.
  await expect(taker.getByRole("button", { name: "Start the assessment" })).toBeDisabled();
  await taker.getByRole("checkbox", { name: /I agree/ }).click();
  await taker.getByRole("button", { name: "Start the assessment" }).click();
  await expect(taker.getByText("Proctoring on")).toBeVisible();

  const done = taker.getByRole("heading", { level: 1, name: /assessment is complete/ });
  let previous = "";
  let checkedQuestionPage = false;
  for (let step = 0; step < 20; step++) {
    const question = taker.getByRole("heading", { level: 1, name: /^Question \d+/ });
    await expect(done.or(question)).toBeVisible();
    if (await done.isVisible()) break;
    const heading = (await question.textContent()) ?? "";
    if (heading === previous) {
      await expect(question).not.toHaveText(previous);
      continue;
    }
    previous = heading;
    if (!checkedQuestionPage) {
      await expect(taker.getByRole("timer")).toBeVisible();
      await expect(taker.getByRole("img", { name: /^Progress: \d+ of up to 4 questions answered/ })).toBeVisible();
      await expectAccessible(taker, "/take (question)");
      checkedQuestionPage = true;
    }
    await answerCurrentQuestion(taker);
    await taker.getByRole("button", { name: "Submit answer" }).click();
    await expect(done.or(question.filter({ hasNotText: new RegExp(`^${heading}$`) }))).toBeVisible({ timeout: 30_000 });
  }
  await expect(done).toBeVisible();
  await expectAccessible(taker, "/take (finished)");
  await takerContext.close();

  // --- Admin: open the result.
  await page.reload();
  await page.getByRole("link", { name: candidate.name }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(candidate.name);
  await expect(page.getByRole("heading", { name: "Scores" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Evaluated", { timeout: 60_000 });
  await expect(page.getByText("/ 10 overall")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Questions and answers" })).toBeVisible();
  await expectAccessible(page, "/admin/sessions/:id");
});

/** Gives some answer to whatever question is shown (the score doesn't matter here). */
async function answerCurrentQuestion(page: import("@playwright/test").Page) {
  const form = page.locator("main form");
  const radios = form.getByRole("radio");
  const checkboxes = form.getByRole("checkbox");
  const selects = form.getByRole("combobox");
  const textbox = form.getByRole("textbox");
  if (await radios.count()) {
    await radios.first().click();
  } else if (await checkboxes.count()) {
    await checkboxes.first().click();
  } else if (await selects.count()) {
    const n = await selects.count();
    for (let i = 0; i < n; i++) await selects.nth(i).selectOption({ index: i + 1 });
  } else if (await form.getByRole("button", { name: /^Move ".*" down$/ }).count()) {
    await form.getByRole("button", { name: /^Move ".*" down$/ }).first().click();
  } else if (await textbox.count()) {
    await textbox.first().fill("Because of tradeoffs between performance and maintainability.\ndef sum_list(xs):\n    return sum(xs)");
  }
}

test("when the session ends elsewhere, the console goes to sign-in and comes back afterwards", async ({ page, baseURL }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Users" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Users" })).toBeVisible();
  // Sign out with the same cookie, as another tab would (the page still has the user cached).
  const out = await page.request.post("/api/auth/sign-out", { data: {}, headers: { Origin: baseURL! } });
  expect(out.ok()).toBe(true);
  // The next API call (navigating, or a background refresh) gets 401 and lands on sign-in, not a dead-end error.
  await page.getByRole("link", { name: "Roles" }).first().click({ timeout: 5_000 }).catch(() => {});
  await expect(page).toHaveURL(/\/login\?redirect=%2Fadmin%2F(users|roles)/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await page.getByLabel("Username or email").fill("admin");
  await page.getByLabel("Password").fill("ardhamaindha-admin");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/(users|roles)$/);
  await expect(page.getByRole("heading", { level: 1, name: /^(Users|Roles)$/ })).toBeVisible();
});
