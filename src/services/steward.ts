import type { Env } from "../env";
import { estimateAbility, SLOPE, THETA_MAX, THETA_MIN } from "../engine/ability";
import { fail, newId, nowIso, parseJson } from "../lib/util";
import { coverage, startBankBuild } from "./bank";
import { DUPLICATE_THRESHOLD, jaccard, minhash, minhashSimilarity, shingles } from "./dedup";

/**
 * Bank Steward (REQUIREMENTS FR-53–55, ARCHITECTURE §7): statistics per question from graded session items,
 * and proposals (relabel, rotate out, retire, merge duplicates, out of scope, review key, fill gaps) that
 * change nothing until staff approve them. Runs on demand and weekly from the cron.
 */

/** Weekly run: Mondays 02:41 UTC (listed in wrangler.jsonc triggers). */
export const STEWARD_CRON = "41 2 * * 1";

export const THRESHOLDS = {
  relabel: { minN: 15, minDiff: 0.75, maxSe: 0.5 },
  rotateOut: { all90d: 40, cohortsOverCap: 3, softCap: 3, restDays: 90 },
  misfit: { minN: 30, outfit: 1.5, infit: 1.3 },
} as const;

export interface Observation {
  theta: number;
  score: number;
}

export interface ItemFit {
  n: number;
  facility: number;
  b: number;
  se: number;
  infit: number;
  outfit: number;
}

const prob = (theta: number, b: number) => 1 / (1 + Math.exp(-SLOPE * (theta - b)));

/**
 * Rasch MAP estimate of an item's difficulty b on the level scale (same model as the ability engine), with a
 * N(label, 1) prior, its standard error, and infit/outfit mean-squares from the residuals.
 */
export function fitItem(obs: Observation[], label: number): ItemFit {
  let b = label;
  for (let it = 0; it < 30; it++) {
    let grad = -(b - label);
    let info = 1;
    for (const o of obs) {
      const p = prob(o.theta, b);
      grad += -SLOPE * (o.score - p);
      info += SLOPE ** 2 * p * (1 - p);
    }
    const step = grad / info;
    b = Math.min(THETA_MAX, Math.max(THETA_MIN, b + step));
    if (Math.abs(step) < 1e-6) break;
  }
  let info = 1;
  let sq = 0;
  let varSum = 0;
  let z2 = 0;
  for (const o of obs) {
    const p = prob(o.theta, b);
    const v = Math.max(1e-6, p * (1 - p));
    info += SLOPE ** 2 * v;
    sq += (o.score - p) ** 2;
    varSum += v;
    z2 += (o.score - p) ** 2 / v;
  }
  const n = obs.length;
  const r = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
  return {
    n,
    facility: n ? r(obs.reduce((a, o) => a + o.score, 0) / n) : 0,
    b: r(b),
    se: r(1 / Math.sqrt(info)),
    infit: n ? r(sq / varSum) : 0,
    outfit: n ? r(z2 / n) : 0,
  };
}

interface GradedItem {
  id: string;
  session_id: string;
  question_id: string | null;
  topic_id: string;
  difficulty: number;
  score: number;
  start_difficulty: number;
}

/** Leave-one-out ability for each bank item: θ from the respondent's other graded items in that topic. */
export function leaveOneOut(items: GradedItem[]): Map<string, number> {
  const groups = new Map<string, GradedItem[]>();
  for (const i of items) {
    const k = `${i.session_id}|${i.topic_id}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(i);
  }
  const out = new Map<string, number>();
  for (const g of groups.values()) {
    for (const it of g) {
      if (!it.question_id) continue;
      const others = g.filter((o) => o.id !== it.id).map((o) => ({ difficulty: o.difficulty, score: o.score, weight: 1 }));
      out.set(it.id, estimateAbility(others, it.start_difficulty).theta);
    }
  }
  return out;
}

export interface QuestionStat extends Partial<ItemFit> {
  question_id: string;
  n: number;
  exposures_all: number;
  exposures_90d: number;
  cohorts_90d: number;
  cohorts_over_cap: number;
  last_exposed_at: string | null;
}

/** Compute and store question_stats for every question that has graded items or exposures. */
export async function computeStats(env: Env): Promise<Map<string, QuestionStat>> {
  const db = env.DB;
  const { results: items } = await db.prepare(
    `SELECT si.id, si.session_id, si.question_id, si.topic_id, si.difficulty, si.score, t.start_difficulty
     FROM session_items si JOIN sessions s ON s.id = si.session_id JOIN tests t ON t.id = s.test_id
     WHERE si.parent_item_id IS NULL AND si.status = 'graded' AND si.score IS NOT NULL AND COALESCE(si.scoring_weight, 1) != 0
     ORDER BY si.presented_at DESC LIMIT 20000`,
  ).all<GradedItem>();
  const theta = leaveOneOut(items);
  const labels = new Map<string, number>();
  const ids = [...new Set(items.map((i) => i.question_id).filter((x): x is string => !!x))];
  if (ids.length) {
    const { results } = await db.prepare("SELECT id, difficulty FROM questions WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<{ id: string; difficulty: number }>();
    for (const r of results) labels.set(r.id, r.difficulty);
  }
  const obsBy = new Map<string, Observation[]>();
  for (const i of items) {
    if (!i.question_id || !labels.has(i.question_id)) continue;
    let o = obsBy.get(i.question_id);
    if (!o) obsBy.set(i.question_id, (o = []));
    o.push({ theta: theta.get(i.id)!, score: Math.min(1, Math.max(0, i.score)) });
  }

  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const { results: exp } = await db.prepare(
    `SELECT question_id, COUNT(*) AS all_n, SUM(exposed_at >= ?1) AS n90, COUNT(DISTINCT CASE WHEN exposed_at >= ?1 THEN cohort_id END) AS cohorts,
       MAX(exposed_at) AS last FROM exposures GROUP BY question_id`,
  ).bind(since).all<{ question_id: string; all_n: number; n90: number; cohorts: number; last: string }>();
  const { results: overCap } = await db.prepare(
    `SELECT question_id, COUNT(*) AS n FROM (SELECT question_id, cohort_id FROM exposures WHERE exposed_at >= ? AND cohort_id IS NOT NULL
       GROUP BY question_id, cohort_id HAVING COUNT(*) >= ?) GROUP BY question_id`,
  ).bind(since, THRESHOLDS.rotateOut.softCap).all<{ question_id: string; n: number }>();
  const overCapBy = new Map(overCap.map((r) => [r.question_id, r.n]));

  const stats = new Map<string, QuestionStat>();
  for (const [qid, obs] of obsBy) {
    stats.set(qid, { question_id: qid, ...fitItem(obs, labels.get(qid)!), exposures_all: 0, exposures_90d: 0, cohorts_90d: 0, cohorts_over_cap: 0, last_exposed_at: null });
  }
  for (const e of exp) {
    const s = stats.get(e.question_id) ?? { question_id: e.question_id, n: 0, exposures_all: 0, exposures_90d: 0, cohorts_90d: 0, cohorts_over_cap: 0, last_exposed_at: null };
    Object.assign(s, { exposures_all: e.all_n, exposures_90d: e.n90 ?? 0, cohorts_90d: e.cohorts, last_exposed_at: e.last, cohorts_over_cap: overCapBy.get(e.question_id) ?? 0 });
    stats.set(e.question_id, s);
  }
  const at = nowIso();
  const stmts = [...stats.values()].map((s) => db.prepare(
    `INSERT INTO question_stats (question_id, n, facility, obs_difficulty, obs_se, infit, outfit, exposures_all, exposures_90d, cohorts_90d, last_exposed_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 WHERE EXISTS (SELECT 1 FROM questions WHERE id = ?1)
     ON CONFLICT(question_id) DO UPDATE SET n = excluded.n, facility = excluded.facility, obs_difficulty = excluded.obs_difficulty, obs_se = excluded.obs_se,
       infit = excluded.infit, outfit = excluded.outfit, exposures_all = excluded.exposures_all, exposures_90d = excluded.exposures_90d,
       cohorts_90d = excluded.cohorts_90d, last_exposed_at = excluded.last_exposed_at, updated_at = excluded.updated_at`,
  ).bind(s.question_id, s.n, s.facility ?? null, s.b ?? null, s.se ?? null, s.infit ?? null, s.outfit ?? null, s.exposures_all, s.exposures_90d, s.cohorts_90d, s.last_exposed_at, at));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return stats;
}

// ---- Proposals --------------------------------------------------------------------------------------------
export type ProposalKind = "fill_gap" | "relabel" | "rotate_out" | "retire" | "merge_duplicate" | "out_of_scope" | "refresh" | "review_key";

export interface NewProposal {
  kind: ProposalKind;
  question_id: string | null;
  payload: Record<string, unknown>;
  evidence: Record<string, unknown>;
}

interface QRow {
  id: string;
  topic_id: string;
  difficulty: number;
  status: "draft" | "active" | "retired";
  prompt: string;
  minhash: string | null;
  blind_solve: string | null;
  scope_check: string;
  flags_json: string;
  rest_until: string | null;
  times_used: number;
  created_at: string;
}

/** Proposals from per-question statistics and signals (pure; no I/O). */
export function proposeForQuestions(questions: QRow[], stats: Map<string, QuestionStat>, now = nowIso()): NewProposal[] {
  const out: NewProposal[] = [];
  const t = THRESHOLDS;
  for (const q of questions) {
    if (q.status !== "active") continue;
    const s = stats.get(q.id);
    if (s && s.n >= t.relabel.minN && s.b !== undefined && s.se !== undefined && Math.abs(s.b - q.difficulty) >= t.relabel.minDiff && s.se < t.relabel.maxSe) {
      const to = Math.min(5, Math.max(1, Math.round(s.b)));
      if (to !== q.difficulty) {
        out.push({ kind: "relabel", question_id: q.id, payload: { from: q.difficulty, to }, evidence: { n: s.n, observed: s.b, se: s.se, facility: s.facility } });
      }
    }
    const resting = q.rest_until && q.rest_until > now;
    if (s && !resting && (s.exposures_90d >= t.rotateOut.all90d || s.cohorts_over_cap >= t.rotateOut.cohortsOverCap)) {
      out.push({ kind: "rotate_out", question_id: q.id, payload: { rest_days: t.rotateOut.restDays }, evidence: { exposures_90d: s.exposures_90d, cohorts_over_cap: s.cohorts_over_cap, cohorts_90d: s.cohorts_90d } });
    }
    if (s && s.n >= t.misfit.minN && ((s.outfit ?? 0) > t.misfit.outfit || (s.infit ?? 0) > t.misfit.infit)) {
      out.push({ kind: "retire", question_id: q.id, payload: { reason: "misfit" }, evidence: { n: s.n, infit: s.infit, outfit: s.outfit, facility: s.facility } });
    }
    const flags = parseJson<string[]>(q.flags_json, []);
    if (q.blind_solve === "fail" || q.blind_solve === "disputed" || flags.includes("key_disputed")) {
      out.push({ kind: "review_key", question_id: q.id, payload: {}, evidence: { blind_solve: q.blind_solve, flags } });
    }
    if (q.scope_check === "fail") {
      out.push({ kind: "out_of_scope", question_id: q.id, payload: {}, evidence: { scope_check: q.scope_check } });
    }
  }
  return out;
}

/** Near-duplicate pairs (active or draft) within each topic; proposes retiring the less-used, newer one. */
export function proposeDuplicates(questions: QRow[]): NewProposal[] {
  const out: NewProposal[] = [];
  const byTopic = new Map<string, QRow[]>();
  for (const q of questions) {
    if (q.status === "retired") continue;
    let g = byTopic.get(q.topic_id);
    if (!g) byTopic.set(q.topic_id, (g = []));
    g.push(q);
  }
  const retiring = new Set<string>();
  for (const g of byTopic.values()) {
    const sets = g.slice(0, 1500).map((q) => {
      const sh = shingles(q.prompt);
      return { q, sh, sig: parseJson<number[] | null>(q.minhash, null) ?? minhash(sh) };
    });
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        const a = sets[i]!;
        const b = sets[j]!;
        if (retiring.has(a.q.id) || retiring.has(b.q.id)) continue;
        if (minhashSimilarity(a.sig, b.sig) < DUPLICATE_THRESHOLD - 0.15) continue;
        const sim = jaccard(a.sh, b.sh);
        if (sim < DUPLICATE_THRESHOLD) continue;
        // Keep the active, more used, older question.
        const rank = (q: QRow) => [q.status === "active" ? 1 : 0, q.times_used, -Date.parse(q.created_at)];
        const ra = rank(a.q);
        const rb = rank(b.q);
        const aWins = ra[0]! !== rb[0]! ? ra[0]! > rb[0]! : ra[1]! !== rb[1]! ? ra[1]! > rb[1]! : ra[2]! >= rb[2]!;
        const keep = aWins ? a.q : b.q;
        const drop = aWins ? b.q : a.q;
        retiring.add(drop.id);
        out.push({ kind: "merge_duplicate", question_id: drop.id, payload: { keep_id: keep.id, retire_id: drop.id }, evidence: { similarity: Math.round(sim * 1000) / 1000 } });
      }
    }
  }
  return out;
}

/** Run the Steward: stats, then new proposals (skipping ones already pending). Returns the run summary. */
export async function runSteward(env: Env, trigger: "manual" | "cron" = "manual") {
  const db = env.DB;
  const runId = newId("stew");
  const stats = await computeStats(env);
  const { results: questions } = await db.prepare(
    `SELECT id, topic_id, difficulty, status, prompt, minhash, blind_solve, scope_check, flags_json, rest_until, times_used, created_at
     FROM questions WHERE status != 'retired' ORDER BY created_at LIMIT 20000`,
  ).all<QRow>();
  const proposals = [...proposeForQuestions(questions, stats), ...proposeDuplicates(questions)];

  // Coverage gaps per published test: one fill-gap proposal per test, refreshed each run.
  const { results: tests } = await db.prepare("SELECT id, title FROM tests WHERE status = 'published' ORDER BY created_at DESC LIMIT 50").all<{ id: string; title: string }>();
  const gapTests: string[] = [];
  for (const t of tests) {
    try {
      const cov = await coverage(db, { testId: t.id });
      if (cov.totals.gap > 0) {
        gapTests.push(t.id);
        const top = cov.cells.filter((c) => c.gap > 0).sort((a, b) => b.gap - a.gap).slice(0, 10)
          .map((c) => ({ topic_id: c.topic_id, subtopic_id: c.subtopic_id, type: c.type, difficulty: c.difficulty, gap: c.gap, target: c.target, active: c.active }));
        proposals.push({ kind: "fill_gap", question_id: null, payload: { test_id: t.id, gap: cov.totals.gap }, evidence: { test: t.title, target: cov.totals.target, active: cov.totals.active, draft: cov.totals.draft, cells: top } });
      }
    } catch {
      // A test without topics has no coverage to fill.
    }
  }

  const { results: pending } = await db.prepare("SELECT id, kind, question_id, payload_json FROM steward_proposals WHERE status = 'pending'")
    .all<{ id: string; kind: ProposalKind; question_id: string | null; payload_json: string }>();
  const pendingKeys = new Set(pending.filter((p) => p.question_id).map((p) => `${p.kind}|${p.question_id}`));
  const stmts: D1PreparedStatement[] = [];
  // Older gap proposals for the same tests are replaced by fresh numbers.
  for (const p of pending) {
    if (p.kind === "fill_gap" && gapTests.includes(String(parseJson<{ test_id?: string }>(p.payload_json, {}).test_id))) {
      stmts.push(db.prepare("UPDATE steward_proposals SET status = 'superseded', decided_at = ? WHERE id = ?").bind(nowIso(), p.id));
    }
  }
  let created = 0;
  const byKind: Record<string, number> = {};
  for (const p of proposals) {
    if (p.question_id && pendingKeys.has(`${p.kind}|${p.question_id}`)) continue;
    if (p.question_id) pendingKeys.add(`${p.kind}|${p.question_id}`);
    stmts.push(db.prepare("INSERT INTO steward_proposals (id, kind, question_id, payload_json, evidence_json, run_id) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(newId("prop"), p.kind, p.question_id, JSON.stringify(p.payload), JSON.stringify(p.evidence), runId));
    created++;
    byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return { run_id: runId, trigger, questions_with_stats: stats.size, created, by_kind: byKind };
}

// ---- Review -----------------------------------------------------------------------------------------------
interface ProposalRow {
  id: string;
  kind: ProposalKind;
  question_id: string | null;
  payload_json: string;
  evidence_json: string;
  status: "pending" | "approved" | "rejected" | "applied" | "superseded";
  run_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  note: string;
  created_at: string;
}

export function presentProposal(p: ProposalRow & { prompt?: string | null; topic_id?: string | null; difficulty?: number | null; type?: string | null }) {
  const { payload_json, evidence_json, ...rest } = p;
  return { ...rest, payload: parseJson<Record<string, unknown>>(payload_json, {}), evidence: parseJson<Record<string, unknown>>(evidence_json, {}) };
}

export async function listProposals(db: D1Database, f: { status?: string; kind?: string; limit?: number }) {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (f.status && f.status !== "any") { where.push("p.status = ?"); binds.push(f.status); }
  if (f.kind) { where.push("p.kind = ?"); binds.push(f.kind); }
  const { results } = await db.prepare(
    `SELECT p.*, q.prompt, q.topic_id, q.difficulty, q.type FROM steward_proposals p LEFT JOIN questions q ON q.id = p.question_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY p.created_at DESC LIMIT ${Math.min(500, Math.max(1, f.limit ?? 200))}`,
  ).bind(...binds).all<ProposalRow & { prompt: string | null; topic_id: string | null; difficulty: number | null; type: string | null }>();
  return results.map(presentProposal);
}

/** Apply one approved proposal. Returns a short note for the audit trail. */
async function applyProposal(env: Env, p: ProposalRow, actor: string): Promise<string> {
  const db = env.DB;
  const at = nowIso();
  const payload = parseJson<Record<string, unknown>>(p.payload_json, {});
  switch (p.kind) {
    case "relabel": {
      const q = await db.prepare("SELECT difficulty, difficulty_version FROM questions WHERE id = ?").bind(p.question_id).first<{ difficulty: number; difficulty_version: number }>();
      if (!q) return "question no longer exists";
      const to = Number(payload.to);
      const version = q.difficulty_version + 1;
      await db.batch([
        db.prepare("UPDATE questions SET difficulty = ?, difficulty_version = ?, updated_at = ? WHERE id = ?").bind(to, version, at, p.question_id),
        db.prepare("INSERT INTO question_relabels (id, question_id, old_difficulty, new_difficulty, version, proposal_id, evidence_json, approved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(newId("rel"), p.question_id, q.difficulty, to, version, p.id, p.evidence_json, actor),
      ]);
      return `level ${q.difficulty} → ${to}`;
    }
    case "rotate_out": {
      const days = Number(payload.rest_days) || THRESHOLDS.rotateOut.restDays;
      const until = new Date(Date.now() + days * 86_400_000).toISOString();
      await db.prepare("UPDATE questions SET rest_until = ?, updated_at = ? WHERE id = ?").bind(until, at, p.question_id).run();
      return `resting until ${until.slice(0, 10)}`;
    }
    case "retire":
    case "out_of_scope":
    case "merge_duplicate": {
      const target = p.kind === "merge_duplicate" ? String(payload.retire_id ?? p.question_id) : p.question_id;
      const reason = p.kind === "retire" ? String(payload.reason ?? "steward") : p.kind === "out_of_scope" ? "out_of_scope" : "duplicate";
      await db.prepare("UPDATE questions SET status = 'retired', retired_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?")
        .bind(reason, actor, at, at, target).run();
      return "retired";
    }
    case "review_key": {
      await db.prepare(
        `UPDATE questions SET status = 'draft', updated_at = ?,
           flags_json = CASE WHEN flags_json LIKE '%key_review%' THEN flags_json ELSE json_insert(flags_json, '$[#]', 'key_review') END
         WHERE id = ?`,
      ).bind(at, p.question_id).run();
      return "moved to drafts for a key review";
    }
    case "fill_gap": {
      const build = await startBankBuild(env, { target: "test", test_id: String(payload.test_id), spread: { mode: "gaps" } }, actor);
      return `build ${build.id} started`;
    }
    case "refresh":
      return "no automatic change";
  }
}

/** Approve (and apply) or reject pending proposals. Nothing changes for proposals that are not pending. */
export async function decideProposals(env: Env, ids: string[], action: "approve" | "reject", actor: string, note = "") {
  if (!ids.length) fail(422, "Select at least one proposal");
  const { results } = await env.DB.prepare("SELECT * FROM steward_proposals WHERE id IN (SELECT value FROM json_each(?)) AND status = 'pending'")
    .bind(JSON.stringify([...new Set(ids)])).all<ProposalRow>();
  const out: { id: string; status: string; note: string }[] = [];
  for (const p of results) {
    const at = nowIso();
    if (action === "reject") {
      await env.DB.prepare("UPDATE steward_proposals SET status = 'rejected', decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'")
        .bind(actor, at, note, p.id).run();
      out.push({ id: p.id, status: "rejected", note });
      continue;
    }
    // Claim it first so two reviewers never apply the same proposal twice.
    const claim = await env.DB.prepare("UPDATE steward_proposals SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .bind(actor, at, p.id).run();
    if (!claim.meta.changes) continue;
    try {
      const applied = await applyProposal(env, p, actor);
      const text = [note, applied].filter(Boolean).join(" · ");
      await env.DB.prepare("UPDATE steward_proposals SET status = 'applied', note = ? WHERE id = ?").bind(text, p.id).run();
      out.push({ id: p.id, status: "applied", note: text });
    } catch (e) {
      const text = `could not apply: ${e instanceof Error ? e.message : String(e)}`;
      await env.DB.prepare("UPDATE steward_proposals SET note = ? WHERE id = ?").bind(text, p.id).run();
      out.push({ id: p.id, status: "approved", note: text });
    }
  }
  return { decided: out };
}

/** Statistics for one question (FR-55). */
export async function questionStats(db: D1Database, questionId: string) {
  const s = await db.prepare("SELECT * FROM question_stats WHERE question_id = ?").bind(questionId).first();
  const { results: relabels } = await db.prepare("SELECT old_difficulty, new_difficulty, version, approved_by, created_at FROM question_relabels WHERE question_id = ? ORDER BY created_at DESC")
    .bind(questionId).all();
  return { stats: s ?? null, relabels };
}
