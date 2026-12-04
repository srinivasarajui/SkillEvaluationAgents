import { expect, test } from "@playwright/test";
import { expectAccessible, signIn } from "./helpers";

/** The Test Builder assistant, end to end with the mock model: chat, approve, open the draft. */
test("the Test Builder drafts a test after the admin approves", async ({ page }) => {
  const title = `Assistant draft ${Date.now()}`;
  await signIn(page);
  await page.getByRole("link", { name: "Tests" }).first().click();
  await page.getByRole("link", { name: /Ask the assistant/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Assistants" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Test Builder" })).toHaveAttribute("aria-selected", "true");

  const composer = page.getByLabel("Message to the Test Builder");
  const log = page.getByRole("log", { name: "Conversation" });
  const say = async (text: string, expectText: string | RegExp) => {
    await composer.fill(text);
    await composer.press("Enter");
    await expect(log).toContainText(expectText);
  };
  await say("Hi", "What should the test be called?");
  await expectAccessible(page, "/admin/agents");
  await say(title, "Is it for hiring or for internal learning?");
  await say("Hiring", "Which topics should it cover?");
  await say("JavaScript", "What is in scope?");
  await say("none", 'Reply "ok" to keep them');
  await say("duration: 20", "Approve it to create the draft");

  const card = page.getByRole("region", { name: "Create this draft test?" });
  await expect(card).toContainText(`Title: ${title}`);
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await expectAccessible(page, "/admin/agents (approval card)");
  // The conversation keeps earlier drafts (and their links): open the one this approval creates.
  const links = page.getByRole("link", { name: "Open the draft test" });
  const before = await links.count();
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(links).toHaveCount(before + 1);
  await links.last().click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(title) })).toBeVisible();
});
