import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

/** Signed-in areas: a 401 there means the session ended (expired, revoked, or signed out elsewhere). */
const SIGNED_IN_AREA = /^\/(admin|me)(\/|$)/;

let redirecting = false;

/**
 * Global QueryCache / MutationCache onError: when an API call in a signed-in area gets 401, forget the
 * cached user and everything loaded with it, and go to the sign-in page (coming back here afterwards).
 * Without this, route guards keep the cached user and every page shows an error whose "Try again"
 * can never succeed. /api/me itself returns null on 401 (see meQuery), so it never lands here.
 */
export function handleUnauthorized(
  error: unknown,
  deps: { queryClient: QueryClient; navigate: (to: { to: "/login"; search: { redirect: string } }) => Promise<unknown>; location: Pick<Location, "pathname" | "search" | "hash"> },
): boolean {
  if (!(error instanceof ApiError) || error.status !== 401) return false;
  const { pathname, search, hash } = deps.location;
  if (!SIGNED_IN_AREA.test(pathname) || redirecting) return false;
  redirecting = true;
  deps.queryClient.setQueryData(["me"], null);
  void deps
    .navigate({ to: "/login", search: { redirect: `${pathname}${search}${hash}` } })
    .finally(() => {
      redirecting = false;
      deps.queryClient.removeQueries({ predicate: (q) => !(q.queryKey.length === 1 && q.queryKey[0] === "me") });
    });
  return true;
}
