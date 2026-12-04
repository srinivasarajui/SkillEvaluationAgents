import { ApiError, requestJson } from "./api";

export type SsoProvider = "google" | "microsoft";

export const SSO_LABELS: Record<SsoProvider, string> = { google: "Google", microsoft: "Microsoft" };

/** Sign in with a username or an email address, and a password (Better Auth). */
export async function signInWithPassword(identifier: string, password: string) {
  const id = identifier.trim();
  try {
    if (id.includes("@")) await requestJson("/api/auth/sign-in/email", { body: { email: id, password, rememberMe: true } });
    else await requestJson("/api/auth/sign-in/username", { body: { username: id, password, rememberMe: true } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) throw new ApiError(401, "That username or password isn't right. Check them and try again.");
    if (e instanceof ApiError && e.status === 429) throw new ApiError(429, "Too many attempts. Wait a minute, then try again.");
    if (e instanceof ApiError && e.code === "ACCOUNT_SUSPENDED") throw new ApiError(403, "This account is suspended. Ask an administrator for help.");
    throw e;
  }
}

export async function signOut() {
  await requestJson("/api/auth/sign-out", { body: {} });
}

/**
 * Start SSO. The server only signs in an existing account with the same email, or creates one for a
 * pending invitation to exactly that email (requestSignUp). The browser leaves for the provider.
 */
export async function signInWithSso(provider: SsoProvider, opts: { callbackURL: string; requestSignUp?: boolean }) {
  const errorCallbackURL = `/login?sso_error=1`;
  const r = await requestJson<{ url?: string; redirect?: boolean }>("/api/auth/sign-in/social", {
    body: { provider, callbackURL: opts.callbackURL, errorCallbackURL, requestSignUp: opts.requestSignUp ?? false },
  });
  if (r?.url) window.location.assign(r.url);
  else throw new ApiError(502, `Couldn't start sign-in with ${SSO_LABELS[provider]}.`);
}
