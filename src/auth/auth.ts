import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { username } from "better-auth/plugins";
import type { Env } from "../env";
import { appOrigin } from "../lib/links";
import { linkMail, sendMail } from "../lib/mailer";
import { fail } from "../lib/util";
import { admitNewUser, applyInvitation } from "./invitations";

export const AUTH_BASE_PATH = "/api/auth";
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;
export const USERNAME_PATTERN = /^[a-zA-Z0-9_.]+$/;

/** Origins allowed to make cookie-authenticated calls: the app origin, the request origin, TRUSTED_ORIGINS. */
export function allowedOrigins(env: Env, requestUrl: string): string[] {
  const extra = (env.TRUSTED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...new Set([appOrigin(env, requestUrl), new URL(requestUrl).origin, ...extra])];
}

/** Which SSO providers are configured (both id and secret set). */
export function ssoProviders(env: Env) {
  return {
    google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    microsoft: !!(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET),
  };
}

const isLocalHttp = (origin: string) => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);

function buildAuth(env: Env, origin: string, trusted: string[]) {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) fail(503, "Sign-in is not configured: set the BETTER_AUTH_SECRET secret");
  const sso = ssoProviders(env);
  return betterAuth({
    appName: "Ardhamaindha? by Vasista",
    baseURL: origin,
    basePath: AUTH_BASE_PATH,
    secret,
    database: env.DB,
    trustedOrigins: trusted,
    telemetry: { enabled: false },
    user: {
      modelName: "auth_user",
      additionalFields: {
        kind: { type: "string", required: false, input: false, defaultValue: "participant" },
        banned: { type: "boolean", required: false, input: false, defaultValue: false },
        banReason: { type: "string", required: false, input: false },
      },
      deleteUser: { enabled: false },
      changeEmail: { enabled: false },
    },
    session: { modelName: "auth_session" },
    account: {
      modelName: "auth_account",
      // SSO links to an existing account only when the provider verified the email (Better Auth default).
      accountLinking: { enabled: true },
    },
    verification: { modelName: "auth_verification" },
    rateLimit: {
      enabled: env.AUTH_RATE_LIMIT !== "off",
      storage: "database",
      modelName: "auth_rate_limit",
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true, // invite-only: accounts come from /api/invitations/:token/accept
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      async sendResetPassword({ user, url }) {
        await sendMail(env, linkMail(user.email, "Reset your password", "Someone asked to reset the password for your account. If it wasn't you, ignore this email.", "Choose a new password", url, "The link works for one hour."));
      },
    },
    socialProviders: {
      ...(sso.google
        ? { google: { clientId: env.GOOGLE_CLIENT_ID!, clientSecret: env.GOOGLE_CLIENT_SECRET!, disableImplicitSignUp: true, prompt: "select_account" as const } }
        : {}),
      ...(sso.microsoft
        ? {
            microsoft: {
              clientId: env.MICROSOFT_CLIENT_ID!,
              clientSecret: env.MICROSOFT_CLIENT_SECRET!,
              tenantId: env.MICROSOFT_TENANT_ID || "common",
              disableImplicitSignUp: true,
            },
          }
        : {}),
    },
    plugins: [username({ minUsernameLength: 3, maxUsernameLength: 30, usernameValidator: (u) => USERNAME_PATTERN.test(u) })],
    databaseHooks: {
      user: {
        create: {
          async before(user, ctx) {
            const inv = await admitNewUser(env.DB, user, ctx?.path);
            return { data: { ...user, kind: inv.kind, name: user.name || inv.name || user.email } };
          },
          async after(user) {
            await applyInvitation(env.DB, user);
          },
        },
      },
      session: {
        create: {
          async before(session) {
            const u = await env.DB.prepare("SELECT banned FROM auth_user WHERE id = ?").bind(session.userId).first<{ banned: number }>();
            if (!u || u.banned) throw new APIError("FORBIDDEN", { code: "ACCOUNT_SUSPENDED", message: "This account is suspended" });
          },
        },
      },
    },
    advanced: {
      cookiePrefix: "ardhamaindha",
      // Secure everywhere except plain-http localhost (some browsers drop Secure cookies there).
      useSecureCookies: !isLocalHttp(origin),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    logger: { level: "warn" },
  });
}

export type Auth = ReturnType<typeof buildAuth>;

const cache = new WeakMap<Env, Map<string, Auth>>();

/** Better Auth configured from this request's env (cached per env object and origin). */
export function getAuth(env: Env, request: Request): Auth {
  const origin = appOrigin(env, request.url);
  const trusted = allowedOrigins(env, request.url);
  const key = `${origin}|${trusted.join(",")}`;
  let byOrigin = cache.get(env);
  if (!byOrigin) cache.set(env, (byOrigin = new Map()));
  let auth = byOrigin.get(key);
  if (!auth) byOrigin.set(key, (auth = buildAuth(env, origin, trusted)));
  return auth;
}
