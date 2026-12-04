import { describe, expect, it } from "vitest";
import type { Me } from "@/lib/queries";
import { visibleNav } from "./app-shell";

const me = (permissions: string[]) => ({ kind: "staff", permissions }) as unknown as Me;

describe("staff navigation", () => {
  it("shows only what the user's permissions allow", () => {
    expect(visibleNav(me(["dashboard.view", "sessions.view", "sessions.review"])).map((n) => n.label)).toEqual(["Dashboard", "Tests", "Test takers"]);
    expect(visibleNav(me(["users.manage", "roles.manage"])).map((n) => n.label)).toEqual(["Users", "Roles"]);
    expect(visibleNav(me([]))).toEqual([]);
  });

  it("shows bank builds and assistants only with their permissions", () => {
    expect(visibleNav(me(["questions.review"])).map((n) => n.label)).toEqual(["Bank builds"]);
    expect(visibleNav(me(["questions.manage"])).map((n) => n.label)).toEqual(["Question bank", "Bank builds", "Topics"]);
    expect(visibleNav(me(["agents.use"])).map((n) => n.label)).toEqual(["Assistants"]);
    expect(visibleNav(me(["proctoring.view"]))).toEqual([]);
    expect(visibleNav(me(["cohorts.manage"])).map((n) => n.label)).toEqual(["Cohorts and teams"]);
  });
});
