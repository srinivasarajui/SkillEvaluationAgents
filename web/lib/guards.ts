import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { meQuery, type Me } from "./queries";

/** A same-site path that is safe to send people back to after signing in. */
export function safeRedirect(target: unknown): string | undefined {
  if (typeof target !== "string") return undefined;
  return target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/\\") ? target : undefined;
}

/** Where a signed-in user lands by default. */
export const homeFor = (me: Me) => (me.kind === "staff" ? "/admin" : "/me");

export async function requireSignedIn(queryClient: QueryClient, href: string): Promise<Me> {
  const me = await queryClient.ensureQueryData(meQuery);
  if (!me) throw redirect({ to: "/login", search: { redirect: href } });
  return me;
}
