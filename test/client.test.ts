import { exports } from "cloudflare:workers";
import { hc } from "hono/client";
import { describe, expect, it } from "vitest";
import type { AppType } from "../src/index";
import { getMailer } from "../src/lib/mailer";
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
  it("falls back to the console without a provider, and picks Resend or the EMAIL binding when configured", () => {
    expect(getMailer({} as never).channel).toBe("console");
    expect(getMailer({ RESEND_API_KEY: "re_x" } as never).channel).toBe("console"); // MAIL_FROM is required too
    expect(getMailer({ RESEND_API_KEY: "re_x", MAIL_FROM: "A <a@example.com>" } as never).channel).toBe("resend");
    expect(getMailer({ EMAIL: { send: async () => ({}) }, MAIL_FROM: "A <a@example.com>" } as never).channel).toBe("email-binding");
  });
});
