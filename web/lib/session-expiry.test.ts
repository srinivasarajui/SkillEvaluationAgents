import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { handleUnauthorized } from "./session-expiry";

const setup = (pathname: string) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["me"], { kind: "staff" });
  queryClient.setQueryData(["users"], { users: [] });
  const navigate = vi.fn(async () => {});
  return { queryClient, navigate, location: { pathname, search: "?q=1", hash: "" } };
};

describe("session expiry", () => {
  it("a 401 in the console forgets the user and goes to sign-in, coming back afterwards", async () => {
    const deps = setup("/admin/users");
    expect(handleUnauthorized(new ApiError(401, "Sign in required"), deps)).toBe(true);
    expect(deps.queryClient.getQueryData(["me"])).toBeNull();
    expect(deps.navigate).toHaveBeenCalledWith({ to: "/login", search: { redirect: "/admin/users?q=1" } });
    await vi.waitFor(() => expect(deps.queryClient.getQueryData(["users"])).toBeUndefined());
  });

  it("ignores other errors, and 401s outside signed-in areas (sign-in form, test links)", () => {
    for (const [err, path] of [[new ApiError(403, "No"), "/admin"], [new ApiError(401, "Wrong password"), "/login"], [new ApiError(401, "x"), "/take"]] as const) {
      const deps = setup(path);
      expect(handleUnauthorized(err, deps)).toBe(false);
      expect(deps.navigate).not.toHaveBeenCalled();
      expect(deps.queryClient.getQueryData(["me"])).not.toBeNull();
    }
  });
});
