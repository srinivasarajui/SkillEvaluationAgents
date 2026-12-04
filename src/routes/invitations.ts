import { Hono } from "hono";
import type { AppEnv } from "../env";
import { getAuth, ssoProviders } from "../auth/auth";
import { type AccountInvitationRow, findInvitationByToken, findPendingInvitation, invitationState } from "../auth/invitations";
import { LINK_PATHS } from "../lib/links";
import { fail } from "../lib/util";
import { acceptInviteRequest, json } from "../lib/validation";

async function pendingInvitation(db: D1Database, token: string): Promise<AccountInvitationRow> {
  const inv = await findInvitationByToken(db, token);
  if (!inv) fail(404, "Invitation not found");
  const state = invitationState(inv);
  if (state === "accepted") fail(410, "This invitation has already been used. Sign in instead.");
  if (state === "revoked") fail(410, "This invitation has been withdrawn");
  if (state === "expired") fail(410, "This invitation has expired. Ask for a new one.");
  return inv;
}

const landingFor = (kind: "staff" | "participant") => (kind === "staff" ? LINK_PATHS.staffHome : LINK_PATHS.myTests);

/**
 * Public account-invitation endpoints, scoped by the one-time token from the invitation link.
 * SSO alternative: the accept page calls Better Auth's POST /api/auth/sign-in/social with
 * { provider, requestSignUp: true, callbackURL }; the account is created only if the provider-verified
 * email has a pending invitation (see admitNewUser).
 */
export const invitations = new Hono<AppEnv>()
  .get("/:token", async (c) => {
    const inv = await pendingInvitation(c.env.DB, c.req.param("token"));
    const taken = await c.env.DB.prepare("SELECT 1 FROM auth_user WHERE email = ?").bind(inv.email).first();
    return c.json({
      email: inv.email,
      name: inv.name,
      kind: inv.kind,
      expires_at: inv.expires_at,
      account_exists: !!taken,
      sso: ssoProviders(c.env),
      redirect_to: landingFor(inv.kind),
    });
  })

  /** Create the account with a username and password, then sign in (sets the session cookie). */
  .post("/:token/accept", json(acceptInviteRequest), async (c) => {
    const inv = await pendingInvitation(c.env.DB, c.req.param("token"));
    const input = c.req.valid("json");
    const username = input.username.toLowerCase();
    if (await c.env.DB.prepare("SELECT 1 FROM auth_user WHERE email = ?").bind(inv.email).first()) {
      fail(409, "An account with this email already exists. Sign in instead.");
    }
    if (await c.env.DB.prepare("SELECT 1 FROM auth_user WHERE username = ?").bind(username).first()) {
      fail(409, "That username is taken; choose another");
    }
    // Account creation applies the email's pending invitation (see admitNewUser); make sure that is this one.
    if ((await findPendingInvitation(c.env.DB, inv.email))?.id !== inv.id) {
      fail(409, "This invitation has been replaced by a newer one. Use the most recent link you received.");
    }
    const auth = getAuth(c.env, c.req.raw);
    const ctx = await auth.$context;
    let userId: string;
    try {
      const user = await ctx.internalAdapter.createUser({
        email: inv.email,
        name: input.name || inv.name || username,
        emailVerified: true, // the invitation was addressed to this email
        username,
        displayUsername: input.username,
      }, { method: "email-password" });
      userId = user.id;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/UNIQUE/i.test(msg)) fail(409, "An account with this email or username already exists");
      throw e;
    }
    await ctx.internalAdapter.linkAccount({
      userId,
      providerId: "credential",
      accountId: userId,
      password: await ctx.password.hash(input.password),
    });
    const { headers } = await auth.api.signInUsername({
      body: { username, password: input.password },
      headers: c.req.raw.headers,
      returnHeaders: true,
    });
    for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
    return c.json({
      user: { id: userId, email: inv.email, username, kind: inv.kind },
      redirect_to: landingFor(inv.kind),
    }, 201);
  });
