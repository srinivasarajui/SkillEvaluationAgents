import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/principal";

/**
 * Question bank API (WP D), mounted at /api/admin/bank: builds (start, progress, cancel), drafts and bulk
 * review, the coverage matrix, and Bank Steward proposals.
 */
export const bank = new Hono<AppEnv>()
  /** Placeholder so the mount and permission are testable; replace freely. */
  .get("/status", requirePermission("questions.manage", "questions.review"), (c) =>
    c.json({ feature: "bank", ready: false }));
