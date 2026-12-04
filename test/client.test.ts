import { exports } from "cloudflare:workers";
import { hc } from "hono/client";
import { describe, expect, it, vi } from "vitest";
import type { AppType } from "../src/index";
import { getMailer, linkMail, sendMail } from "../src/lib/mailer";
import { uniq } from "./helpers";

const client = hc<AppType>("https://example.com", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => exports.default.fetch(new Request(input, init)),
  headers: { Authorization: "Bearer test-admin-key" },
});

describe("typed client (hc<AppType>)", () => {
  it("calls the API with typed routes, bodies and responses", async () => {
    const health = await client.api.health.$get();
    expect((await health.json()).ok).toBe(true);

    const created = await client.api.admin.topics.$post({ json: { name: uniq("Typed"), description: "via hc" } });
    expect(created.status).toBe(201);
    const { topic } = await created.json();
    expect(topic.name).toMatch(/^Typed/);

    const list = await client.api.admin.topics.$get();
    const { topics } = await list.json();
    expect(topics.some((t) => t.id === topic.id)).toBe(true);

    const me = await client.api.me.$get();
    const body = await me.json();
    expect(body.via).toBe("api_key");
    expect(body.permissions).toContain("users.manage");
  });

  it("validation errors keep the readable 422 format", async () => {
    const r = await client.api.admin.topics.$post({ json: { name: "   " } as never });
    expect(r.status).toBe(422);
    expect(((await r.json()) as unknown as { error: string }).error).toMatch(/^name: /);
  });
});

describe("mailer", () => {
  it("falls back to the console only in local development, and picks Resend or the EMAIL binding when configured", () => {
    const local = "http://localhost:5173/accept-invite#tok";
    const remote = "https://app.example.com/accept-invite#tok";
    expect(getMailer({} as never, local).channel).toBe("console");
    expect(getMailer({ RESEND_API_KEY: "re_x" } as never, local).channel).toBe("console"); // MAIL_FROM is required too
    expect(getMailer({ RESEND_API_KEY: "re_x", MAIL_FROM: "A <a@example.com>" } as never).channel).toBe("resend");
    expect(getMailer({ EMAIL: { send: async () => ({}) }, MAIL_FROM: "A <a@example.com>" } as never).channel).toBe("email-binding");
    // Outside localhost, no provider means no email and no link in the logs.
    expect(getMailer({} as never, remote).channel).toBe("none");
    expect(getMailer({} as never).channel).toBe("none");
    expect(getMailer({ MAIL_CONSOLE: "on" } as never, remote).channel).toBe("console");
    expect(getMailer({ MAIL_CONSOLE: "off" } as never, local).channel).toBe("none");
  });

  it("without a provider in production, a password reset logs no token-bearing link", async () => {
    const logs: string[] = [];
    const spies = (["log", "warn", "info", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" "))));
    try {
      const r = await sendMail({} as never, linkMail("admin@example.com", "Reset your password", "intro", "Choose a new password",
        "https://app.example.com/api/auth/reset-password/SECRET-TOKEN?callbackURL=%2Flogin"));
      expect(r).toMatchObject({ channel: "none", sent: false });
      expect(logs.join("\n")).not.toContain("SECRET-TOKEN");
      expect(logs.join("\n")).not.toContain("admin@example.com");
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});
