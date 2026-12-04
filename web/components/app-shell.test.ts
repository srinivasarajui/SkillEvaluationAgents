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
});
