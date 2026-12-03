import { $, esc, md, pct, store, toast, TYPE_LABELS } from "/common.js";

const app = $("#app");
const TYPES = Object.keys(TYPE_LABELS);
const FOCUSES = ["knowledge", "application", "design", "best_practice", "debugging"];
let key = store.get("adminKey") || "";
let topicsCache = [];

async function api(path, { method, body } = {}) {
  const res = await fetch(`/api/admin${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { go("settings"); throw new Error("Enter a valid admin API key in Settings"); }
  if (!res.ok && res.status !== 202) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
const statusTag = (s) => `<span class="tag ${{ evaluated: "ok", published: "ok", active: "ok", in_progress: "warn", evaluating: "warn", draft: "warn", failed: "bad", revoked: "bad", expired: "bad", retired: "bad" }[s] ?? ""}">${esc(s)}</span>`;
const topicName = (id) => topicsCache.flatMap((t) => [t, ...t.subtopics]).find((t) => t.id === id)?.name ?? "";
async function loadTopics() { topicsCache = (await api("/topics")).topics; return topicsCache; }
const topicOptions = (sel = "") => topicsCache.map((t) => `<option value="${t.id}" ${t.id === sel ? "selected" : ""}>${esc(t.name)}</option>`).join("");
const subOptions = (topicId) => `<option value="">— any / none —</option>` + (topicsCache.find((t) => t.id === topicId)?.subtopics ?? []).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("");

// ---- Router ------------------------------------------------------------------------------
const views = { topics, bank, tests, settings, test: testView, session: sessionView };
function go(view, arg) { location.hash = arg ? `${view}/${arg}` : view; }
async function route() {
  const [view, arg] = location.hash.slice(1).split("/");
  const v = views[view] ? view : key ? "tests" : "settings";
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === v || (v === "test" && b.dataset.view === "tests") || (v === "session" && b.dataset.view === "tests")));
  app.innerHTML = `<div class="panel muted">Loading…</div>`;
  try { await views[v](arg); } catch (e) { app.innerHTML = `<div class="panel">${esc(e.message)}</div>`; }
}
document.querySelectorAll("#nav button").forEach((b) => (b.onclick = () => go(b.dataset.view)));
window.addEventListener("hashchange", route);

// ---- Settings ------------------------------------------------------------------------------
async function settings() {
  app.innerHTML = `
    <div class="panel"><h2>Admin API key</h2>
      <p class="muted small">Stored in this browser only. Set it on the server with <code>wrangler secret put ADMIN_API_KEY</code>.</p>
      <div class="row"><input id="key" type="password" value="${esc(key)}" placeholder="ADMIN_API_KEY"><button class="primary" id="save" style="flex:0 0 auto">Save</button></div>
    </div>
    <div class="panel"><h2>AI agents</h2><div id="llm" class="muted">${key ? "Loading…" : "Save a key first."}</div>
      <p class="muted small">Change models per agent with the <code>LLM_DEFAULT</code>, <code>LLM_GENERATOR</code>, <code>LLM_GRADER</code> and <code>LLM_REPORTER</code> variables (format <code>provider:model</code>).</p></div>`;
  $("#save").onclick = run(async () => { key = $("#key").value.trim(); store.set("adminKey", key); await api("/config/llm"); toast("Saved"); go("tests"); });
  if (key) {
    const c = await api("/config/llm").catch(() => null);
    if (c) $("#llm").innerHTML = `<table>${Object.entries(c.agents).map(([a, m]) => `<tr><th>${esc(a)}</th><td><code>${esc(m)}</code></td></tr>`).join("")}<tr><th>AI Gateway</th><td>${esc(c.gateway || "not configured")}</td></tr></table>`;
  }
}

// ---- Topics ----------------------------------------------------------------------------------
async function topics() {
  await loadTopics();
  app.innerHTML = `
    <div class="panel"><h2>Add a topic</h2>
      <div class="row"><input id="tname" placeholder="Topic, e.g. React"><input id="tdesc" placeholder="Description (optional)"><button class="primary" id="addt" style="flex:0 0 auto">Add topic</button></div>
    </div>
    ${topicsCache.map((t) => `
      <div class="panel">
        <div class="row" style="align-items:center"><h2 style="margin:0">${esc(t.name)}</h2>
          <span class="muted small" style="flex:0 0 auto">${t.question_count} question(s)</span>
          <button class="danger" data-del="${t.id}" style="flex:0 0 auto">Delete</button></div>
        ${t.description ? `<p class="muted">${esc(t.description)}</p>` : ""}
        <h3>Sub-topics</h3>
        ${t.subtopics.length ? `<ul>${t.subtopics.map((s) => `<li>${esc(s.name)} <span class="muted small">${s.description ? `— ${esc(s.description)}` : ""} (${s.question_count})</span> <button class="danger small" data-del="${s.id}">×</button></li>`).join("")}</ul>` : `<p class="muted small">None yet — the whole topic is tested as one.</p>`}
        <div class="row"><input id="sn-${t.id}" placeholder="Sub-topic, e.g. Hooks"><input id="sd-${t.id}" placeholder="Description (optional)"><button data-addsub="${t.id}" style="flex:0 0 auto">Add sub-topic</button></div>
      </div>`).join("")}`;
  $("#addt").onclick = run(async () => { await api("/topics", { body: { name: $("#tname").value, description: $("#tdesc").value } }); topics(); });
  app.querySelectorAll("[data-addsub]").forEach((b) => (b.onclick = run(async () => {
    const id = b.dataset.addsub;
    await api("/topics", { body: { name: $(`#sn-${id}`).value, description: $(`#sd-${id}`).value, parent_id: id } });
    topics();
  })));
  app.querySelectorAll("[data-del]").forEach((b) => (b.onclick = run(async () => { if (confirm("Delete?")) { await api(`/topics/${b.dataset.del}`, { method: "DELETE" }); topics(); } })));
}

// ---- Question bank --------------------------------------------------------------------------------
const TEMPLATES = {
  mcq_single: { prompt: "", difficulty: 3, focus: "knowledge", options: ["", "", "", ""], correct: 0, explanation: "" },
  mcq_multi: { prompt: "", difficulty: 3, focus: "knowledge", options: ["", "", "", "", ""], correct: [0, 1], explanation: "" },
  matching: { prompt: "Match each item to …", difficulty: 3, focus: "knowledge", left: ["", "", ""], right: ["match for left 1", "match for left 2", "match for left 3", "optional distractor"] },
  ordering: { prompt: "Put these in the correct order", difficulty: 3, focus: "application", items: ["first", "second", "third", "fourth"] },
  text: { prompt: "", difficulty: 3, focus: "design", rubric: "", reference_answer: "" },
  coding: { prompt: "", difficulty: 3, focus: "application", language: "python", starter_code: "", rubric: "", reference_answer: "" },
};

async function bank() {
  await loadTopics();
  if (!topicsCache.length) { app.innerHTML = `<div class="panel">Add topics first.</div>`; return; }
  const typeOpts = TYPES.map((t) => `<option value="${t}">${TYPE_LABELS[t]}</option>`).join("");
  app.innerHTML = `
    <div class="panel"><h2>Generate questions with AI</h2>
      <div class="row">
        <div><label>Topic</label><select id="g-topic">${topicOptions()}</select></div>
        <div><label>Sub-topic</label><select id="g-sub"></select></div>
        <div><label>Type</label><select id="g-type">${typeOpts}</select></div>
      </div>
      <div class="row">
        <div><label>Difficulty (1–5)</label><input id="g-diff" type="number" min="1" max="5" value="3"></div>
        <div><label>Focus</label><select id="g-focus"><option value="">Let the agent choose</option>${FOCUSES.map((f) => `<option>${f}</option>`).join("")}</select></div>
        <div><label>How many</label><input id="g-count" type="number" min="1" max="10" value="3"></div>
        <div><label>Language (coding)</label><input id="g-lang" placeholder="e.g. typescript"></div>
      </div>
      <div class="actions"><button class="primary" id="gen">Generate drafts</button><span class="muted small">Generated questions are saved as drafts for review.</span></div>
    </div>
    <div class="panel"><h2>Add a question manually</h2>
      <div class="row">
        <div><label>Topic</label><select id="m-topic">${topicOptions()}</select></div>
        <div><label>Sub-topic</label><select id="m-sub"></select></div>
        <div><label>Type</label><select id="m-type">${typeOpts}</select></div>
      </div>
      <label>Question (JSON — indexes are 0-based; for matching, right[i] matches left[i] and extra right items are distractors; ordering items are in the correct order)</label>
      <textarea class="code" id="m-json" style="min-height:200px"></textarea>
      <div class="actions"><button class="primary" id="madd">Add question</button></div>
    </div>
    <div class="panel"><h2>Bank</h2>
      <div class="row">
        <select id="f-topic"><option value="">All topics</option>${topicOptions()}</select>
        <select id="f-status"><option value="">Any status</option><option>draft</option><option>active</option><option>retired</option></select>
        <select id="f-type"><option value="">Any type</option>${typeOpts}</select>
      </div>
      <div id="qlist" class="table-wrap"></div>
    </div>`;
  const syncSub = (t, s) => ($(s).innerHTML = subOptions($(t).value));
  $("#g-topic").onchange = () => syncSub("#g-topic", "#g-sub");
  $("#m-topic").onchange = () => syncSub("#m-topic", "#m-sub");
  syncSub("#g-topic", "#g-sub"); syncSub("#m-topic", "#m-sub");
  const tmpl = () => ($("#m-json").value = JSON.stringify(TEMPLATES[$("#m-type").value], null, 2));
  $("#m-type").onchange = tmpl; tmpl();
  $("#gen").onclick = run(async () => {
    $("#gen").disabled = true; $("#gen").textContent = "Generating…";
    try {
      const r = await api("/questions/generate", { body: {
        topic_id: $("#g-topic").value, subtopic_id: $("#g-sub").value || null, type: $("#g-type").value,
        difficulty: Number($("#g-diff").value), count: Number($("#g-count").value),
        ...($("#g-focus").value ? { focus: $("#g-focus").value } : {}), ...($("#g-lang").value ? { language: $("#g-lang").value } : {}),
      } });
      toast(`${r.questions.length} draft question(s) added`);
      $("#f-status").value = "draft"; listQuestions();
    } finally { $("#gen").disabled = false; $("#gen").textContent = "Generate drafts"; }
  });
  $("#madd").onclick = run(async () => {
    let q;
    try { q = JSON.parse($("#m-json").value); } catch { throw new Error("The question is not valid JSON"); }
    await api("/questions", { body: { ...q, type: $("#m-type").value, topic_id: $("#m-topic").value, subtopic_id: $("#m-sub").value || null } });
    toast("Question added"); listQuestions();
  });
  ["#f-topic", "#f-status", "#f-type"].forEach((s) => ($(s).onchange = listQuestions));
  listQuestions();
}

async function listQuestions() {
  const qs = new URLSearchParams(Object.entries({ topic_id: $("#f-topic").value, status: $("#f-status").value, type: $("#f-type").value }).filter(([, v]) => v));
  const { questions } = await api(`/questions?${qs}`);
  $("#qlist").innerHTML = questions.length ? `<table><tr><th>Question</th><th>Topic</th><th>Type</th><th>Diff.</th><th>Status</th><th></th></tr>${questions.map((q) => `
    <tr><td><details><summary>${esc(q.prompt.slice(0, 110))}${q.prompt.length > 110 ? "…" : ""}</summary>${md(q.prompt)}<pre>${esc(JSON.stringify(Object.fromEntries(Object.entries(q).filter(([k]) => !["id", "prompt", "topic_id", "subtopic_id", "created_at", "updated_at"].includes(k))), null, 2))}</pre></details></td>
      <td>${esc(topicName(q.topic_id))}${q.subtopic_id ? `<br><span class="muted small">${esc(topicName(q.subtopic_id))}</span>` : ""}</td>
      <td>${esc(TYPE_LABELS[q.type])}<br><span class="muted small">${esc(q.focus)}</span></td><td>${q.difficulty}</td>
      <td>${statusTag(q.status)}<br><span class="muted small">${esc(q.source)} · used ${q.times_used}×</span></td>
      <td>${q.status !== "active" ? `<button data-st="active" data-id="${q.id}">Activate</button>` : ""}${q.status !== "retired" ? ` <button data-st="retired" data-id="${q.id}">Retire</button>` : ""} <button class="danger" data-delq="${q.id}">Delete</button></td></tr>`).join("")}</table>` : `<p class="muted">No questions match.</p>`;
  $("#qlist").querySelectorAll("[data-st]").forEach((b) => (b.onclick = run(async () => { await api(`/questions/${b.dataset.id}`, { method: "PATCH", body: { status: b.dataset.st } }); listQuestions(); })));
  $("#qlist").querySelectorAll("[data-delq]").forEach((b) => (b.onclick = run(async () => { if (confirm("Delete this question?")) { await api(`/questions/${b.dataset.delq}`, { method: "DELETE" }); listQuestions(); } })));
}

// ---- Tests --------------------------------------------------------------------------------------------
async function tests() {
  await loadTopics();
  const { tests: list } = await api("/tests");
  app.innerHTML = `
    <div class="panel"><h2>Tests</h2>${list.length ? `<div class="table-wrap"><table><tr><th>Title</th><th>Purpose</th><th>Time</th><th>Status</th><th>Sessions</th></tr>
      ${list.map((t) => `<tr><td><a href="#test/${t.id}">${esc(t.title)}</a></td><td>${esc(t.purpose)}</td><td>${t.duration_minutes} min</td><td>${statusTag(t.status)}</td><td>${t.session_count}</td></tr>`).join("")}</table></div>` : `<p class="muted">No tests yet.</p>`}</div>
    <div class="panel"><h2>Create a test</h2>${topicsCache.length ? testForm() : "Add topics first."}</div>`;
  if (topicsCache.length) bindTestForm();
}

function testForm() {
  return `
    <div class="row"><div><label>Title</label><input id="t-title" placeholder="e.g. Senior frontend engineer"></div>
      <div><label>Purpose</label><select id="t-purpose"><option value="hiring">Hiring</option><option value="internal">Internal (employees)</option></select></div></div>
    <label>Description shown to the person (optional)</label><textarea id="t-desc" rows="2"></textarea>
    <h3>Topics</h3>
    ${topicsCache.map((t) => `
      <div class="panel" style="padding:10px 12px;margin-bottom:8px">
        <label class="inline"><input type="checkbox" data-topic="${t.id}"> <strong>${esc(t.name)}</strong></label>
        <label class="inline">weight <input type="number" min="0.1" step="0.1" value="1" data-weight="${t.id}" style="width:80px"></label>
        ${t.subtopics.length ? `<div class="small" style="margin-top:6px">${t.subtopics.map((s) => `<label class="inline"><input type="checkbox" data-sub="${t.id}" value="${s.id}"> ${esc(s.name)}</label>`).join("")}<span class="muted">(none ticked = all)</span></div>` : ""}
      </div>`).join("")}
    <h3>Settings</h3>
    <div class="row">
      <div><label>Time limit (minutes)</label><input id="t-dur" type="number" min="5" max="300" value="45"></div>
      <div><label>Start difficulty (1–5)</label><input id="t-start" type="number" min="1" max="5" value="3"></div>
      <div><label>Max questions</label><input id="t-max" type="number" min="1" max="200" value="40"></div>
    </div>
    <div class="row">
      <div><label>Question source</label><select id="t-src"><option value="hybrid">Bank first, AI fills gaps</option><option value="bank_only">Bank only</option><option value="ai_only">AI only</option></select></div>
      <div><label>Follow-ups per question</label><select id="t-fu"><option value="1">1</option><option value="2">2</option><option value="0">None</option></select></div>
      <div><label>Report visible to the person</label><select id="t-vis"><option value="">Default for purpose</option><option value="evaluator">No — evaluators only</option><option value="candidate_summary">Scores and summary</option><option value="candidate_full">Full report</option></select></div>
    </div>
    <label>Question types</label>
    <div>${TYPES.map((t) => `<label class="inline"><input type="checkbox" data-type="${t}" checked> ${TYPE_LABELS[t]}</label>`).join("")}</div>
    <div class="actions"><button class="primary" id="t-create">Create test</button></div>`;
}

function bindTestForm() {
  $("#t-create").onclick = run(async () => {
    const topics = [...app.querySelectorAll("[data-topic]:checked")].map((c) => ({
      topic_id: c.dataset.topic,
      weight: Number(app.querySelector(`[data-weight="${c.dataset.topic}"]`).value) || 1,
      subtopic_ids: [...app.querySelectorAll(`[data-sub="${c.dataset.topic}"]:checked`)].map((s) => s.value),
    }));
    const fu = Number($("#t-fu").value);
    const r = await api("/tests", { body: {
      title: $("#t-title").value, description: $("#t-desc").value, purpose: $("#t-purpose").value,
      duration_minutes: Number($("#t-dur").value), start_difficulty: Number($("#t-start").value), max_questions: Number($("#t-max").value),
      source_mode: $("#t-src").value, followups_enabled: fu > 0, max_followups: fu,
      question_types: [...app.querySelectorAll("[data-type]:checked")].map((c) => c.dataset.type),
      ...($("#t-vis").value ? { report_visibility: $("#t-vis").value } : {}), topics,
    } });
    go("test", r.test.id);
  });
}

async function testView(id) {
  const [{ test: t }, { sessions }] = await Promise.all([api(`/tests/${id}`), api(`/tests/${id}/sessions`)]);
  app.innerHTML = `
    <div class="panel"><h2>${esc(t.title)} ${statusTag(t.status)}</h2>
      <p class="muted small">${esc(t.purpose)} · ${t.duration_minutes} min · start difficulty ${t.start_difficulty} · up to ${t.max_questions} questions · source ${esc(t.source_mode)} · follow-ups ${t.followups_enabled ? t.max_followups : "off"} · report: ${esc(t.report_visibility)}</p>
      <p>${t.topics.map((x) => `<strong>${esc(x.name)}</strong> ×${x.weight}${x.subtopic_ids.length ? ` (${x.subtopic_ids.map((s) => esc(topicName(s))).join(", ")})` : ""}`).join(" · ")}</p>
      <p class="small">Types: ${t.question_types.map((q) => TYPE_LABELS[q]).join(", ")}</p>
      <div class="actions">${t.status === "draft" ? `<button class="primary" id="pub">Publish</button>` : ""}${t.status !== "archived" ? `<button id="arch">Archive</button>` : ""}</div>
    </div>
    ${t.status === "published" ? `<div class="panel"><h2>Invite someone</h2>
      <div class="row"><input id="i-name" placeholder="Name"><input id="i-email" placeholder="Email"><select id="i-kind"><option value="candidate">Candidate</option><option value="employee">Employee</option></select><button class="primary" id="inv" style="flex:0 0 auto">Create link</button></div>
      <div id="i-out"></div></div>` : ""}
    <div class="panel"><h2>Sessions</h2>${sessions.length ? `<div class="table-wrap"><table><tr><th>Person</th><th>Status</th><th>Questions</th><th>Score</th><th>Recommendation</th><th></th></tr>
      ${sessions.map((s) => `<tr><td>${esc(s.person_name)}<br><span class="muted small">${esc(s.person_email)} · ${esc(s.person_kind)}</span></td><td>${statusTag(s.status)}${s.error ? `<br><span class="small" style="color:var(--bad)">${esc(s.error)}</span>` : ""}</td>
        <td>${s.questions}</td><td>${s.overall_score ?? "–"}${s.overall_score != null ? "/10" : ""}</td><td>${esc(s.recommendation ?? "")}</td>
        <td><a href="#session/${s.id}">Open</a>${s.status === "invited" ? ` · <button data-revoke="${s.id}">Revoke</button>` : ""}</td></tr>`).join("")}</table></div>` : `<p class="muted">No sessions yet.</p>`}</div>`;
  $("#pub") && ($("#pub").onclick = run(async () => { await api(`/tests/${id}/publish`, { body: {} }); testView(id); }));
  $("#arch") && ($("#arch").onclick = run(async () => { if (confirm("Archive this test?")) { await api(`/tests/${id}/archive`, { body: {} }); testView(id); } }));
  $("#inv") && ($("#inv").onclick = run(async () => {
    const r = await api(`/tests/${id}/invitations`, { body: { name: $("#i-name").value, email: $("#i-email").value, kind: $("#i-kind").value } });
    $("#i-out").innerHTML = `<p>Send this private link to ${esc(r.person.name)} (expires ${new Date(r.invite_expires_at).toLocaleDateString()}). It is shown only once.</p><div class="row"><input readonly value="${esc(r.url)}" id="i-url"><button id="copy" style="flex:0 0 auto">Copy</button></div>`;
    $("#copy").onclick = () => navigator.clipboard.writeText(r.url).then(() => toast("Copied"));
  }));
  app.querySelectorAll("[data-revoke]").forEach((b) => (b.onclick = run(async () => { await api(`/sessions/${b.dataset.revoke}/revoke`, { body: {} }); testView(id); })));
}

// ---- Session report -------------------------------------------------------------------------------------
function answerText(i) {
  const r = i.response; const c = i.content;
  if (!r) return `<span class="muted">—</span>`;
  switch (i.type) {
    case "mcq_single": return r.selected == null ? "No answer" : esc(c.options[r.selected]);
    case "mcq_multi": return (r.selected ?? []).map((s) => esc(c.options[s])).join("<br>") || "No answer";
    case "matching": return c.left.map((l, k) => `${esc(l)} → ${r.matches?.[k] == null ? "—" : esc(c.right[r.matches[k]])}`).join("<br>");
    case "ordering": return (r.order ?? []).map((k) => esc(c.items[k])).join(" → ") || "No answer";
    case "coding": return `<pre>${esc(r.code)}</pre>`;
    default: return md(r.text);
  }
}

async function sessionView(id) {
  const d = await api(`/sessions/${id}`);
  const rep = d.report;
  const s = d.session;
  app.innerHTML = `
    <div class="panel"><p class="small"><a href="#test/${d.test.id}">← ${esc(d.test.title)}</a></p>
      <h2>${esc(d.person.name)} ${statusTag(s.status)}</h2>
      <p class="muted small">${esc(d.person.email)} · ${esc(d.person.kind)} · started ${s.started_at ? new Date(s.started_at).toLocaleString() : "—"} · ended: ${esc(s.end_reason ?? "—")}</p>
      ${s.error ? `<p style="color:var(--bad)">${esc(s.error)}</p>` : ""}
      <div class="actions"><button id="reeval">Re-run evaluation</button><button id="regrade">Re-grade AI items and re-run</button></div>
    </div>
    <div class="panel"><div class="row" style="align-items:center">
        <div style="flex:0 0 auto"><div class="muted small">Overall</div><div class="score-big">${d.overall_score ?? "–"}<span class="muted" style="font-size:18px"> / 10</span></div><div>${esc(d.overall_level ?? "")}</div></div>
        <div class="grid2">${(d.topic_scores ?? []).map((t) => `<div><strong>${esc(t.name)}</strong> — ${t.score == null ? "not assessed" : `${t.score}/10 ± ${t.std_error} · ${esc(t.level)}`} <span class="muted small">(${t.items} items, weight ${t.weight})</span><div class="bar"><span style="width:${(t.score ?? 0) * 10}%"></span></div></div>`).join("")}</div>
      </div>
      ${rep?.recommendation ? `<p><strong>Recommendation (advisory):</strong> ${esc(rep.recommendation.replace("_", " "))}</p>` : ""}
    </div>
    ${rep ? `<div class="panel"><h2>Assessment report</h2>
      <h3>Scope</h3><p class="small">${rep.coverage.questions_asked} questions and ${rep.coverage.followups_asked} follow-ups in ${rep.coverage.time_used_minutes ?? "?"} of ${rep.coverage.duration_minutes} minutes.</p>
      <ul class="small">${rep.coverage.topics.map((t) => `<li><strong>${esc(t.topic)}</strong>: ${t.questions} questions, difficulty ${t.difficulty_range ? t.difficulty_range.join("–") : "—"}; covered ${t.subtopics_covered.map(esc).join(", ") || "—"}; types ${t.types_used.map((x) => esc(TYPE_LABELS[x] ?? x)).join(", ")}</li>`).join("")}</ul>
      <h3>Summary</h3><p>${esc(rep.summary)}</p>
      ${rep.topics.map((t) => `<h3>${esc(t.topic)}</h3><p>${esc(t.assessment)}</p>
        ${t.strengths.length ? `<p><strong>Strengths:</strong> ${t.strengths.map(esc).join("; ")}</p>` : ""}
        ${t.gaps.length ? `<p><strong>Gaps:</strong> ${t.gaps.map(esc).join("; ")}</p>` : ""}
        <p><strong>Design &amp; best practices:</strong> ${esc(t.design_and_best_practices)}</p>`).join("")}
      ${rep.learning_plan.length ? `<h3>${d.test.purpose === "hiring" ? "Probe next" : "Learning plan"}</h3><ol>${rep.learning_plan.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}
    </div>` : ""}
    <div class="panel"><h2>Evidence</h2>
      ${d.items.map((i) => `
        <div class="panel" style="margin-left:${i.parent_item_id ? 24 : 0}px">
          <div class="muted small">#${i.seq} · ${esc(i.topic)}${i.subtopic ? ` / ${esc(i.subtopic)}` : ""} · ${i.parent_item_id ? "follow-up" : esc(TYPE_LABELS[i.type])} · ${esc(i.focus)} · difficulty ${i.difficulty} · ${statusTag(i.status)}</div>
          ${md(i.prompt)}
          <div><strong>Answer:</strong> ${answerText(i)}</div>
          <p class="small"><strong>Score:</strong> ${pct(i.score)} ${i.graded_by ? `<span class="tag">${esc(i.graded_by)}</span>` : ""} ${i.confidence != null && i.graded_by === "ai" ? `<span class="muted">confidence ${pct(i.confidence)}</span>` : ""}<br>${esc(i.feedback ?? "")}</p>
          ${["answered", "graded"].includes(i.status) ? `<div class="row small"><input type="number" min="0" max="100" placeholder="Override score %" data-ov="${i.id}" style="flex:0 0 160px"><input placeholder="Reviewer note" data-ovn="${i.id}"><button data-ovb="${i.id}" style="flex:0 0 auto">Override</button></div>` : ""}
        </div>`).join("") || `<p class="muted">No answers yet.</p>`}
    </div>
    <div class="panel"><h2>Integrity signals</h2>${d.events.length ? `<p class="small">${Object.entries(d.events.reduce((a, e) => ((a[e.type] = (a[e.type] ?? 0) + 1), a), {})).map(([k, v]) => `${esc(k)}: ${v}`).join(" · ")}</p>` : `<p class="muted small">None recorded.</p>`}<p class="muted small">Signals are context for reviewers; they never change the score.</p></div>`;
  $("#reeval").onclick = run(async () => { await api(`/sessions/${id}/reevaluate`, { body: {} }); toast("Evaluation started"); setTimeout(() => sessionView(id), 1500); });
  $("#regrade").onclick = run(async () => { if (confirm("Re-grade all AI-graded answers?")) { await api(`/sessions/${id}/reevaluate?regrade=true`, { body: {} }); toast("Evaluation started"); setTimeout(() => sessionView(id), 1500); } });
  app.querySelectorAll("[data-ovb]").forEach((b) => (b.onclick = run(async () => {
    const iid = b.dataset.ovb;
    const v = Number(app.querySelector(`[data-ov="${iid}"]`).value);
    if (Number.isNaN(v) || v < 0 || v > 100) throw new Error("Enter a score from 0 to 100");
    await api(`/items/${iid}`, { method: "PATCH", body: { score: v / 100, feedback: app.querySelector(`[data-ovn="${iid}"]`).value || undefined } });
    toast("Score updated"); sessionView(id);
  })));
}

route();
