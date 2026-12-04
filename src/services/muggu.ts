/**
 * The "muggu" of a session for staff: each question asked, in order, with its topic, difficulty, score and
 * state. The admin dashboard draws it as a small dot pattern (web/components/muggu.tsx).
 */
export interface MugguDot {
  topic_id: string;
  topic: string;
  difficulty: number;
  /** 0–1 once graded, otherwise null. */
  score: number | null;
  followup: boolean;
  state: "current" | "answered" | "graded" | "skipped";
}

interface Row {
  session_id: string;
  topic_id: string;
  topic: string | null;
  difficulty: number;
  score: number | null;
  parent_item_id: string | null;
  status: "presented" | "answered" | "graded" | "skipped";
}

/** Session id → its dots, for up to 100 sessions at a time. Sessions with no items map to an empty list. */
export async function sessionTrails(db: D1Database, sessionIds: string[]): Promise<Record<string, MugguDot[]>> {
  const ids = [...new Set(sessionIds)].slice(0, 100);
  const out: Record<string, MugguDot[]> = Object.fromEntries(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const { results } = await db.prepare(
    `SELECT i.session_id, i.topic_id, t.name AS topic, i.difficulty, i.score, i.parent_item_id, i.status
     FROM session_items i LEFT JOIN topics t ON t.id = i.topic_id
     WHERE i.session_id IN (${ids.map(() => "?").join(",")}) ORDER BY i.session_id, i.seq`,
  ).bind(...ids).all<Row>();
  for (const r of results) {
    out[r.session_id]!.push({
      topic_id: r.topic_id,
      topic: r.topic ?? "",
      difficulty: r.difficulty,
      score: r.status === "graded" ? r.score : null,
      followup: r.parent_item_id !== null,
      state: r.status === "presented" ? "current" : r.status,
    });
  }
  return out;
}

/** Sessions finished in each of the last `weeks` weeks, oldest first. */
export function weeklyCounts(endedAt: string[], now: number, weeks = 8): number[] {
  const counts = new Array<number>(weeks).fill(0);
  const week = 7 * 86_400_000;
  for (const at of endedAt) {
    const age = Math.floor((now - Date.parse(at)) / week);
    if (age >= 0 && age < weeks) counts[weeks - 1 - age]!++;
  }
  return counts;
}
