import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";

export const ADMIN = { username: "admin", password: "ardhamaindha-admin" };

export async function signIn(page: Page, user = ADMIN) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(user.username);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin/);
}

/** WCAG 2.2 A/AA checks with axe-core; fails with the list of violations. */
export async function expectAccessible(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const summary = results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.map((n) => n.target.join(" ")).join("\n    ")}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

export const REVIEWER = { username: "reviewer", password: "ardhamaindha-reviewer" };

/** Cookie-authenticated JSON request from a signed-in page, like the app makes it. Fails on any non-2xx. */
export async function api<T = any>(page: Page, method: "GET" | "POST" | "PUT" | "PATCH", path: string, data?: unknown): Promise<T> {
  const origin = new URL(page.url()).origin;
  const r = await page.request.fetch(path, { method, data, headers: { Origin: origin } });
  expect(r.status(), `${method} ${path}: ${await r.text()}`).toBeLessThan(300);
  return r.json() as Promise<T>;
}

/** Runs SQL on the e2e database (scripts/e2e-server.mjs persists it in .wrangler/e2e). Test setup only. */
export function e2eSql(sql: string) {
  execFileSync("npx", ["wrangler", "d1", "execute", "skill-eval-db", "--local", "--persist-to", ".wrangler/e2e", "--command", sql], { stdio: "pipe" });
}

/**
 * A published, bank-only test on a fresh topic with single-choice questions at every level (several per level),
 * so the run is deterministic: the right option is always "Right answer".
 */
export async function bankTest(
  page: Page,
  opts: { title: string; perLevel?: number; max_questions?: number; proctoring_level?: "off" | "browser" | "camera"; purpose?: "hiring" | "internal"; report_visibility?: string },
) {
  const topic = await api(page, "POST", "/api/admin/topics", { name: `${opts.title} topic` });
  const prompts: string[] = [];
  for (let level = 1; level <= 5; level++) {
    for (let n = 1; n <= (opts.perLevel ?? 3); n++) {
      const prompt = `${opts.title}: level ${level} question ${n}. Which option is right?`;
      prompts.push(prompt);
      await api(page, "POST", "/api/admin/questions", {
        topic_id: topic.topic.id, type: "mcq_single", difficulty: level, prompt, options: ["Right answer", "Wrong answer", "Another wrong answer"], correct: 0,
      });
    }
  }
  const created = await api(page, "POST", "/api/admin/tests", {
    title: opts.title,
    purpose: opts.purpose ?? "internal",
    topics: [{ topic_id: topic.topic.id }],
    source_mode: "bank_only",
    question_types: ["mcq_single"],
    followups_enabled: false,
    duration_minutes: 20,
    max_questions: opts.max_questions ?? 5,
    start_difficulty: 2,
    surprise_rate: 0,
    proctoring_level: opts.proctoring_level ?? "browser",
    ...(opts.report_visibility ? { report_visibility: opts.report_visibility } : {}),
  });
  const testId = created.test.id as string;
  await api(page, "POST", `/api/admin/tests/${testId}/publish`, {});
  return { testId, topicId: topic.topic.id as string, prompts };
}

/** Invites someone to a test by private link; returns the path + hash to open and the session id. */
export async function invite(page: Page, testId: string, person: { name: string; email: string }) {
  const r = await api(page, "POST", `/api/admin/tests/${testId}/invitations`, { ...person, delivery: "link", notify: false });
  const url = new URL(r.url as string);
  return { link: url.pathname + url.hash, sessionId: r.session_id as string };
}
