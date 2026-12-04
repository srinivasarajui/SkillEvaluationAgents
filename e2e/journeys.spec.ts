import { type Browser, expect, type Page, test } from "@playwright/test";
import { api, bankTest, e2eSql, expectAccessible, invite, REVIEWER, signIn } from "./helpers";

/**
 * The owner's acceptance journeys (docs/IMPLEMENTATION_PLAN.md §5), end to end with the mock agents
 * (LLM_DEFAULT=mock:mock): Test Builder and Question Author chats, the taker's consent / adaptive run /
 * End test, walking away, retakes, integrity events, and permission gating for a reviewer.
 */

const stamp = () => Date.now().toString(36);

/** Opens a private link in a fresh browser context (no staff cookies), agrees to proctoring and starts. */
async function startAsTaker(browser: Browser, baseURL: string, link: string, name: string) {
  const ctx = await browser.newContext({ baseURL });
  const taker = await ctx.newPage();
  await taker.goto(link);
  await expect(taker.getByRole("heading", { level: 1, name: `Hello ${name}` })).toBeVisible();
  const start = taker.getByRole("button", { name: "Start the assessment" });
  await expect(start).toBeVisible(); // the proctoring notice loads with it
  const agree = taker.getByRole("checkbox", { name: /I agree/ });
  if (await agree.count()) {
    await expect(start).toBeDisabled();
    await agree.click();
  }
  await start.click();
  await expect(taker.getByRole("heading", { level: 1, name: /^Question 1/ })).toBeVisible();
  return { ctx, taker };
}

const questionHeading = (p: Page) => p.getByRole("heading", { level: 1, name: /^Question \d+/ });

/** Reads the prompt shown, picks "Right answer" and submits; waits for the next question (or the end). */
async function answerRight(taker: Page): Promise<string> {
  const heading = (await questionHeading(taker).textContent()) ?? "";
  const prompt = ((await taker.locator("[id^=prompt-]").textContent()) ?? "").trim();
  await taker.locator("main form").getByRole("radio", { name: "Right answer" }).click();
  await taker.getByRole("button", { name: "Submit answer" }).click();
  const done = taker.getByRole("heading", { level: 1, name: /complete|Time is up|ended the test/ });
  await expect(done.or(questionHeading(taker).filter({ hasNotText: new RegExp(`^${heading}$`) }))).toBeVisible({ timeout: 30_000 });
  return prompt;
}

async function endTest(taker: Page) {
  await taker.getByRole("button", { name: "End test" }).click();
  const dialog = taker.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: "End the test now?" })).toBeVisible();
  await expect(dialog).toContainText("there will be no score for this test");
  await expectAccessible(taker, "/take (End test confirmation)");
  await dialog.getByRole("button", { name: "End test without a score" }).click();
  await expect(taker.getByRole("heading", { level: 1, name: "Thank you. You ended the test." })).toBeVisible();
  await expect(taker.getByText("Because the test was ended early, there is no score.")).toBeVisible();
}

// ---- (a) Test Builder → draft with scope chips and Browser proctoring → publish → invite ----------------
test("(a) the admin drafts a test with the Test Builder, with scope chips and Browser proctoring, publishes and invites", async ({ page }) => {
  const title = `Builder journey ${stamp()}`;
  await signIn(page);
  await page.goto("/admin/agents?mode=test_builder");
  const composer = page.getByLabel("Message to the Test Builder");
  const log = page.getByRole("log", { name: "Conversation" });
  const say = async (text: string, expectText: string | RegExp) => {
    await composer.fill(text);
    await composer.press("Enter");
    await expect(log).toContainText(expectText);
  };
  await say("I need a new test", "What should the test be called?");
  await say(title, "Is it for hiring or for internal learning?");
  await say("internal learning", "Which topics should it cover?");
  await say("JavaScript", "What is in scope?");
  await say("concepts: closures, promises; exclude: jQuery", 'Reply "ok" to keep them');
  // Several changes in one message; the summary repeats them.
  await composer.fill("proctoring: browser\nduration: 15\nsurprise: 10%");
  await composer.press("Enter");
  await expect(log).toContainText("Approve it to create the draft");
  await expect(log).toContainText("proctoring: browser");

  const card = page.getByRole("region", { name: "Create this draft test?" });
  await expect(card).toContainText(`Title: ${title}`);
  await expect(card).toContainText("Proctoring: browser signals");
  // The conversation keeps earlier drafts (and their links): open the one this approval creates.
  const links = page.getByRole("link", { name: "Open the draft test" });
  const before = await links.count();
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(links).toHaveCount(before + 1);
  await links.last().click();

  await expect(page.getByRole("heading", { level: 1, name: new RegExp(title) })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Draft");
  const setup = page.locator("dl").first();
  await expect(setup).toContainText("Proctoring");
  await expect(setup).toContainText("Browser");
  await expect(setup).toContainText("Up to 10% of questions");
  // The scope card: inherited chips from the topic, and the test's own "leave out" chip from the chat.
  const scope = page.locator("[data-slot=card]", { has: page.getByText("Scope", { exact: true }) });
  await expect(scope).toContainText("From JavaScript");
  await expect(scope).toContainText("jQuery");
  await expectAccessible(page, "/admin/tests/:id (draft from the Test Builder)");

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Published");

  await page.getByLabel("Name").fill("Bina Builder");
  await page.getByLabel("Email", { exact: true }).fill(`bina+${stamp()}@example.com`);
  await page.getByRole("radio", { name: "Candidate (hiring)" }).click();
  await page.getByRole("radio", { name: "Private link only" }).click();
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Private test link" })).toHaveValue(/\/take#.+/);
  await expect(page.getByRole("link", { name: "Bina Builder" })).toBeVisible();
});

// ---- (b) Question Author → clarifying questions → multi-level build → bulk approve → coverage ----------
test("(b) the Question Author asks clarifying questions, builds several levels, drafts are approved in bulk and coverage updates", async ({ page }) => {
  const topicName = `Author journey ${stamp()}`;
  await signIn(page);
  await api(page, "POST", "/api/admin/topics", { name: topicName });

  await page.goto("/admin/agents?mode=question_author");
  await expect(page.getByRole("tab", { name: "Question Author" })).toHaveAttribute("aria-selected", "true");
  const composer = page.getByLabel("Message to the Question Author");
  const log = page.getByRole("log", { name: "Conversation" });
  const say = async (text: string, expectText: string | RegExp) => {
    await composer.fill(text);
    await composer.press("Enter");
    await expect(log).toContainText(expectText);
  };
  await say("Please make some questions", "Which topic should the questions cover?");
  await say(topicName, "What is in scope?");
  await say("none", "Which difficulty levels");
  await say("1-3", "Which question types, and how many");
  await say("single choice, 6 questions", "Approve it to start the build");
  await expect(log).toContainText(`6 questions on ${topicName}`);

  const card = page.getByRole("region", { name: "Start this question build?" });
  await expect(card).toContainText("Difficulty: levels 1, 2, 3");
  await expectAccessible(page, "/admin/agents (Question Author approval)");
  const builds = page.getByRole("region", { name: "Build started" });
  const before = await builds.count();
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(builds).toHaveCount(before + 1);
  const started = builds.last();
  await expect(started.getByText(/^Done: \d+ draft questions? ready for review\.$/)).toBeVisible({ timeout: 60_000 });

  // Coverage before review: nothing active yet, the drafts are waiting.
  await page.goto("/admin/bank?tab=coverage");
  await expect(page.getByRole("heading", { level: 1, name: "Bank builds" })).toBeVisible();
  await page.getByLabel("Show coverage for").selectOption({ label: topicName });
  const totals = page.getByText(/active and \d+ draft questions against/);
  await expect(totals).toContainText(/^0 active and [1-9]\d* draft/);
  await expectAccessible(page, "/admin/bank (coverage)");

  // Bulk review: select every draft from this topic and approve them at once.
  await page.getByRole("tab", { name: "Drafts" }).click();
  await page.getByLabel("Topic").selectOption({ label: topicName });
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const drafts = await rows.count();
  expect(drafts).toBeGreaterThan(0);
  // Several levels in one run.
  const levels = new Set((await page.locator("tbody tr td:nth-child(4)").allTextContents()).map((t) => t.trim().slice(0, 1)));
  expect(levels.size).toBeGreaterThan(1);
  await expectAccessible(page, "/admin/bank (drafts)");
  await page.getByRole("checkbox", { name: "Select all shown" }).click();
  await expect(page.getByRole("toolbar", { name: "Bulk actions" })).toContainText(`${drafts} selected`);
  await page.getByRole("toolbar", { name: "Bulk actions" }).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Nothing to review here")).toBeVisible();

  // Coverage after review: the approved questions now count as active.
  await page.getByRole("tab", { name: "Coverage" }).click();
  await page.getByLabel("Show coverage for").selectOption({ label: topicName });
  await expect(page.getByText(/active and \d+ draft questions against/)).toContainText(new RegExp(`^${drafts} active and 0 draft`));
});

// ---- (c) Taker: consent, adaptive answers, End test → no score; staff sees the record -------------------
test("(c) the taker agrees to proctoring, difficulty rises with right answers, End test gives no score, staff see the record", async ({ page, browser, baseURL }) => {
  const title = `Taker journey ${stamp()}`;
  await signIn(page);
  const { testId } = await bankTest(page, { title, max_questions: 8 });
  const name = "Teja Taker";
  const { link, sessionId } = await invite(page, testId, { name, email: `teja+${stamp()}@example.com` });

  const { ctx, taker } = await startAsTaker(browser, baseURL!, link, name);
  await expect(taker.getByText("Proctoring on")).toBeVisible();
  for (let i = 0; i < 4; i++) await answerRight(taker);
  await expect(questionHeading(taker)).toHaveText(/^Question 5/);
  await endTest(taker);
  await expectAccessible(taker, "/take (ended early)");
  await taker.reload();
  await expect(taker.getByRole("heading", { level: 1, name: "Thank you. You ended the test." })).toBeVisible();
  await expect(taker.getByText(/out of 10|\/ 10/)).toHaveCount(0);
  await ctx.close();

  // Difficulty moved up with right answers (surprises are off for this test).
  const detail = await api(page, "GET", `/api/admin/sessions/${sessionId}`);
  const served = (detail.items as { difficulty: number; status: string }[]).map((i) => i.difficulty);
  expect(served.length).toBeGreaterThanOrEqual(5);
  expect(Math.max(...served.slice(1, 5))).toBeGreaterThan(served[0]!);
  for (let i = 1; i < 4; i++) expect(served[i]!).toBeGreaterThanOrEqual(served[i - 1]!);
  expect(detail.session.end_kind).toBe("ended_early");

  await page.goto(`/admin/sessions/${sessionId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(name);
  await expect(page.getByText("Ended early", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/The person chose End test at question 5/)).toBeVisible();
  await expect(page.getByText("There is no score for this session.", { exact: false })).toBeVisible();
  await expect(page.getByText("/ 10 overall")).toHaveCount(0);
  await expect(page.getByText(/^No score\. The test was ended early/)).toBeVisible();
  await page.getByRole("tab", { name: "How questions were chosen" }).click();
  await expect(page.getByRole("heading", { name: "How questions were chosen" })).toBeVisible();
  await expect(page.getByRole("cell", { name: /^random first question/ })).toBeVisible();
  await expectAccessible(page, "/admin/sessions/:id (ended early)");
});

// ---- (d) Walked away and time ran out: taker sees no score, staff do ------------------------------------
test("(d) when time runs out after the taker walked away, the taker sees no score and staff see it", async ({ page, browser, baseURL }) => {
  const title = `Walk away ${stamp()}`;
  await signIn(page);
  // Internal test with the full report for the person, so hiding the score is the walk-away rule, not the setting.
  const { testId } = await bankTest(page, { title, proctoring_level: "off", report_visibility: "candidate_full" });
  const name = "Wren Walker";
  const { link, sessionId } = await invite(page, testId, { name, email: `wren+${stamp()}@example.com` });

  const { ctx, taker } = await startAsTaker(browser, baseURL!, link, name);
  await answerRight(taker);
  await answerRight(taker);
  await ctx.close(); // walks away: no more heartbeats

  // Fast-forward: the deadline passed a minute ago and the last sign of life was 10 minutes before that.
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  e2eSql(`UPDATE sessions SET started_at = '${iso(20 * 60_000)}', deadline_at = '${iso(60_000)}', last_activity_at = '${iso(11 * 60_000)}' WHERE id = '${sessionId}'`);
  const cron = await page.request.get("/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*");
  expect(cron.ok()).toBe(true);

  const ctx2 = await browser.newContext({ baseURL });
  const back = await ctx2.newPage();
  await back.goto(link);
  await expect(back.getByRole("heading", { level: 1, name: "Time is up. Thank you." })).toBeVisible({ timeout: 30_000 });
  await expect(back.getByText("The evaluation team will share the results with you.")).toBeVisible();
  await expect(back.getByText(/out of 10|\/ 10/)).toHaveCount(0);
  await expectAccessible(back, "/take (time up, walked away)");
  await ctx2.close();

  await page.goto(`/admin/sessions/${sessionId}`);
  await expect(page.getByText("Left without finishing", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/the person was not shown it/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Evaluated", { timeout: 60_000 });
  await expect(page.getByText("/ 10 overall")).toBeVisible();
});

// ---- (e) Retake through a fresh invitation never repeats a question -------------------------------------
test("(e) a retake through a fresh invitation never repeats a question the person has seen", async ({ page, browser, baseURL }) => {
  const title = `Retake ${stamp()}`;
  await signIn(page);
  const { testId } = await bankTest(page, { title, perLevel: 4, max_questions: 5, proctoring_level: "off" });
  const person = { name: "Ravi Retake", email: `ravi+${stamp()}@example.com` };

  const seen: string[] = [];
  const first = await invite(page, testId, person);
  const run1 = await startAsTaker(browser, baseURL!, first.link, person.name);
  for (let i = 0; i < 3; i++) seen.push(await answerRight(run1.taker));
  seen.push(((await run1.taker.locator("[id^=prompt-]").textContent()) ?? "").trim()); // shown, then ended
  await endTest(run1.taker);
  await run1.ctx.close();

  // The admin decides: a fresh invitation to the same person.
  const second = await invite(page, testId, person);
  expect(second.sessionId).not.toBe(first.sessionId);
  const run2 = await startAsTaker(browser, baseURL!, second.link, person.name);
  const again: string[] = [];
  for (let i = 0; i < 5; i++) {
    if (!(await questionHeading(run2.taker).isVisible())) break;
    again.push(await answerRight(run2.taker));
  }
  await run2.ctx.close();
  expect(again.length).toBeGreaterThanOrEqual(3);
  for (const p of again) expect(seen, `repeated on retake: ${p}`).not.toContain(p);

  // Staff see both sessions on the test page.
  await page.goto(`/admin/tests/${testId}`);
  await expect(page.getByRole("link", { name: person.name })).toHaveCount(2);
});

// ---- (f) Integrity panel shows events after tab switches -------------------------------------------------
test("(f) the integrity panel shows events after the taker switches tabs and opens a second tab", async ({ page, browser, baseURL }) => {
  const title = `Integrity ${stamp()}`;
  await signIn(page);
  const { testId } = await bankTest(page, { title, proctoring_level: "browser", purpose: "hiring" });
  const name = "Ishan Integrity";
  const { link, sessionId } = await invite(page, testId, { name, email: `ishan+${stamp()}@example.com` });

  const { ctx, taker } = await startAsTaker(browser, baseURL!, link, name);
  await answerRight(taker);
  // Switch away from the test tab twice (headless Chrome never hides the page by itself, so tell it the tab is hidden).
  for (let i = 0; i < 2; i++) {
    await taker.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await taker.waitForTimeout(1_500);
    await taker.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  // A real second tab with the same link in the same browser.
  const second = await ctx.newPage();
  await second.goto(link);
  await expect(second.getByRole("heading", { level: 1 })).toBeVisible();
  // Once its question loads, the first tab hears from it (BroadcastChannel) and notes the second tab.
  await expect(second.getByRole("heading", { level: 1, name: /^Question \d+/ })).toBeVisible();
  await second.close();
  await taker.bringToFront();
  await answerRight(taker); // keeps going: nothing is blocked
  await endTest(taker); // the page flushes its queued events as the test ends
  await ctx.close();

  await page.goto(`/admin/sessions/${sessionId}`);
  const panel = page.locator("[data-slot=card]", { has: page.getByText("Integrity", { exact: true }) });
  await expect(panel).toContainText("Proctoring: Browser");
  await panel.getByText(/^Timeline \(\d+\)$/).click();
  await expect(panel.getByRole("cell", { name: "Left the test tab" }).first()).toBeVisible();
  await expect(panel.getByRole("cell", { name: "Test open in another tab" })).toBeVisible();
  await expect(panel.getByRole("cell", { name: "Agreed to the proctoring notice" })).toBeVisible();
  await expectAccessible(page, "/admin/sessions/:id (integrity)");
});

// ---- (g) A reviewer without the permissions cannot reach the bank, the assistants or proctoring ---------
test("(g) a reviewer cannot reach the question bank, the assistants or the proctoring details", async ({ page, browser, baseURL }) => {
  // Admin: a session with integrity events for the reviewer to look at.
  await signIn(page);
  const { testId } = await bankTest(page, { title: `Reviewer gate ${stamp()}`, proctoring_level: "browser" });
  const { sessionId } = await invite(page, testId, { name: "Gita Gate", email: `gita+${stamp()}@example.com` });

  const ctx = await browser.newContext({ baseURL });
  const reviewer = await ctx.newPage();
  await signIn(reviewer, REVIEWER);
  const nav = reviewer.getByRole("navigation").first();
  await expect(nav.getByRole("link", { name: "Dashboard" })).toBeVisible();
  for (const hidden of ["Question bank", "Bank builds", "Assistants", "Topics", "Users", "Roles"]) await expect(nav.getByRole("link", { name: hidden })).toHaveCount(0);

  await reviewer.goto("/admin/bank");
  await expect(reviewer.getByText(/You don't have access to/)).toBeVisible();
  await reviewer.goto("/admin/agents");
  await expect(reviewer.getByText("You don't have access to the assistants")).toBeVisible();
  await expectAccessible(reviewer, "/admin/agents (no access)");
  await reviewer.goto(`/admin/sessions/${sessionId}`);
  await expect(reviewer.getByRole("heading", { level: 1 })).toContainText("Gita Gate");
  await expect(reviewer.getByText("Integrity", { exact: true })).toHaveCount(0);

  // The APIs refuse too, not just the pages.
  const origin = new URL(reviewer.url()).origin;
  for (const [method, path] of [
    ["GET", "/api/admin/bank/builds"],
    ["GET", "/api/admin/bank/drafts"],
    ["POST", "/api/admin/bank/builds"],
    ["GET", `/api/proctoring/sessions/${sessionId}`],
    ["POST", `/api/proctoring/sessions/${sessionId}/review`],
  ] as const) {
    const r = await reviewer.request.fetch(path, { method, data: method === "POST" ? {} : undefined, headers: { Origin: origin } });
    expect([401, 403], `${method} ${path}`).toContain(r.status());
  }
  expect((await reviewer.request.get("/api/agents/modes")).status(), "the assistants API").toBe(403);
  expect((await reviewer.request.get("/api/agents/staff/test_builder")).status(), "the assistants' chat endpoint").toBeGreaterThanOrEqual(400);
  await ctx.close();
});
