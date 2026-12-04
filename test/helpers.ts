import { env, exports } from "cloudflare:workers";

export const ADMIN = { Authorization: "Bearer test-admin-key", "Content-Type": "application/json" };

export async function call(path: string, init: { method?: string; body?: unknown; admin?: boolean; raw?: string } = {}) {
  const res = await exports.default.fetch(`https://example.com${path}`, {
    method: init.method ?? (init.body === undefined && init.raw === undefined ? "GET" : "POST"),
    headers: init.admin === false ? { "Content-Type": "application/json" } : ADMIN,
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { _raw: text };
  }
  return { status: res.status, json };
}

export async function waitForStatus(sessionId: string, wanted: string, ms = 10_000) {
  const until = Date.now() + ms;
  for (;;) {
    const s = await env.DB.prepare("SELECT status, error FROM sessions WHERE id = ?").bind(sessionId).first<{ status: string; error: string }>();
    if (s?.status === wanted) return s;
    if ((s?.status === "failed" && wanted !== "failed") || Date.now() > until) throw new Error(`session status ${s?.status} (${s?.error ?? ""})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

let n = 0;
/** Unique name per call so tests sharing one database never collide. */
export const uniq = (base: string) => `${base} ${Date.now().toString(36)}${(n++).toString(36)}`;

/** Correct (or wrong) answer for an item produced by the mock generator. */
export function answerFor(item: any, good: boolean) {
  switch (item.type) {
    case "mcq_single":
      return { selected: good ? item.options.indexOf("Right answer") : item.options.findIndex((o: string) => o !== "Right answer") };
    case "mcq_multi":
      return {
        selected: item.options
          .map((o: string, i: number) => [o, i] as const)
          .filter(([o]: readonly [string, number]) => (good ? o.startsWith("Right") : o.startsWith("Wrong")))
          .map(([, i]: readonly [string, number]) => i),
      };
    case "matching": {
      const want: Record<string, string> = { Alpha: "First", Beta: "Second", Gamma: "Third" };
      return { matches: item.left.map((l: string) => item.right.indexOf(want[l])).map((v: number) => (good ? v : (v + 1) % item.right.length)) };
    }
    case "ordering": {
      const order = ["Step one", "Step two", "Step three", "Step four"].map((s) => item.items.indexOf(s));
      return { order: good ? order : [...order].reverse() };
    }
    case "coding":
      return { code: good ? "def solve(xs):\n    return sorted(xs)\n" : "" };
    default:
      return { text: good ? "A thorough answer explaining the trade-offs, why it is used, and best practices." : "" };
  }
}

/** Create a topic + test, publish it, invite someone. Returns ids and the invitation token. */
export async function setup(opts: {
  test?: Record<string, unknown>;
  subtopics?: string[];
  topics?: number;
  invite?: Record<string, unknown>;
  publish?: boolean;
} = {}) {
  const topicIds: string[] = [];
  const subIds: string[][] = [];
  for (let t = 0; t < (opts.topics ?? 1); t++) {
    const topic = await call("/api/admin/topics", { body: { name: uniq("Topic") } });
    if (topic.status !== 201) throw new Error(`topic: ${topic.status} ${JSON.stringify(topic.json)}`);
    topicIds.push(topic.json.topic.id);
    const subs: string[] = [];
    for (const s of opts.subtopics ?? []) {
      const st = await call("/api/admin/topics", { body: { name: s, parent_id: topic.json.topic.id } });
      subs.push(st.json.topic.id);
    }
    subIds.push(subs);
  }
  const test = await call("/api/admin/tests", {
    body: {
      title: uniq("Test"),
      topics: topicIds.map((id, i) => ({ topic_id: id, subtopic_ids: subIds[i] })),
      ...opts.test,
    },
  });
  if (test.status !== 201) throw new Error(`test: ${test.status} ${JSON.stringify(test.json)}`);
  const testId = test.json.test.id as string;
  if (opts.publish === false) return { topicIds, subIds, testId, token: "", sessionId: "" };
  const pub = await call(`/api/admin/tests/${testId}/publish`, { body: {} });
  if (pub.status !== 200) throw new Error(`publish: ${pub.status} ${JSON.stringify(pub.json)}`);
  const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Tester", email: `${uniq("t").replace(/\s/g, "")}@example.com`, ...opts.invite } });
  if (inv.status !== 201) throw new Error(`invite: ${inv.status} ${JSON.stringify(inv.json)}`);
  return { topicIds, subIds, testId, token: inv.json.token as string, sessionId: inv.json.session_id as string };
}

export const taker = {
  get: (token: string, sub = "") => call(`/api/session/${token}${sub}`, { admin: false }),
  post: (token: string, sub: string, body: unknown = {}) => call(`/api/session/${token}${sub}`, { body, admin: false }),
};

/** Move a session's deadline so it lies `msFromNow` from now (negative = in the past). */
export async function setDeadline(sessionId: string, msFromNow: number) {
  await env.DB.prepare("UPDATE sessions SET deadline_at = ? WHERE id = ?").bind(new Date(Date.now() + msFromNow).toISOString(), sessionId).run();
}
