import type { Env } from "../env";

/**
 * Public URLs the API hands out. The React app (web/routes) owns these routes; change both together.
 * Tokens travel in the URL fragment so they never reach the server, its logs or Referer headers.
 * The app also accepts /take/<token> and /accept-invite/<token>, and the old /take.html#<token> links.
 */
export const LINK_PATHS = {
  take: "/take#",
  acceptInvite: "/accept-invite#",
  myTests: "/me",
  signIn: "/login",
  staffHome: "/admin",
} as const;

/** The app's public origin: AUTH_BASE_URL when set, otherwise the origin the request came in on. */
export function appOrigin(env: Env, requestUrl: string): string {
  const base = env.AUTH_BASE_URL?.trim();
  if (base) {
    try {
      return new URL(base).origin;
    } catch {
      /* fall through to the request origin */
    }
  }
  return new URL(requestUrl).origin;
}

export const takeUrl = (origin: string, token: string) => `${origin}${LINK_PATHS.take}${token}`;
export const acceptInviteUrl = (origin: string, token: string) => `${origin}${LINK_PATHS.acceptInvite}${token}`;
export const myTestsUrl = (origin: string) => `${origin}${LINK_PATHS.myTests}`;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The session token behind an account holder's "My tests" link: HMAC(secret, session id), so the server
 * can rebuild a working link on demand while storing only its hash (sessions.account_token_hash).
 * Returns null when no secret is configured.
 */
export async function accountSessionToken(env: Env, sessionId: string): Promise<string | null> {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`account-session-link:${sessionId}`));
  return base64url(new Uint8Array(sig));
}
