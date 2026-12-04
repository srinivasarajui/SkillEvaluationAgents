import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/principal";

/**
 * Scope model API (WP C), mounted at /api/admin/scope: vocabulary (scope_terms), scope chips for topics and
 * tests (scope_items), the effective scope of a test, and the "re-check scope" action.
 */
export const scope = new Hono<AppEnv>()
  /** Placeholder so the mount and permission are testable; replace freely. */
  .get("/status", requirePermission("topics.manage", "tests.manage", "questions.manage"), (c) =>
    c.json({ feature: "scope", ready: false }));
