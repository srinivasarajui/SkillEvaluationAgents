import { $, esc, md, toast, TYPE_LABELS } from "/common.js";

const token = location.hash.slice(1);
const app = $("#app");
let deadline = null; // ms epoch, corrected for clock skew
let timerHandle = null;
let current = null;  // current item
let busy = false;

async function api(path, body) {
  const res = await fetch(`/api/session/${encodeURIComponent(token)}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 202) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

let nextTimeUpCheck = 0;
function setClock(state) {
  if (state.remaining_seconds == null) { deadline = null; $("#timer").textContent = ""; return; }
  deadline = Date.now() + state.remaining_seconds * 1000;
  if (!timerHandle) timerHandle = setInterval(tick, 1000);
  tick();
}
function tick() {
  if (!deadline) return;
  const s = Math.max(0, Math.round((deadline - Date.now()) / 1000));
  const el = $("#timer");
  el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left`;
  el.classList.toggle("low", s < 120);
  // Ask the server once when time runs out, then back off (it ends the session after a short grace period).
  if (s === 0 && !busy && Date.now() >= nextTimeUpCheck) {
    nextTimeUpCheck = Date.now() + 10_000;
    refresh();
  }
}

// ---- Integrity signals (FR-23): batched, never affect the score -----------------------
const pending = [];
const note = (type, detail = "") => { if (current) pending.push({ type, detail }); };
window.addEventListener("blur", () => note("blur"));
document.addEventListener("visibilitychange", () => document.hidden && note("visibility_hidden"));
document.addEventListener("paste", (e) => note("paste", `${(e.clipboardData?.getData("text") || "").length} chars`));
document.addEventListener("copy", () => note("copy"));
setInterval(() => {
  if (!pending.length) return;
  api("/events", { events: pending.splice(0, 50) }).catch(() => {});
}, 5000);

// ---- Screens ----------------------------------------------------------------------------
function intro(info) {
  $("#title").textContent = info.test.title;
  const topics = info.test.topics.map((t) => `<li><strong>${esc(t.name)}</strong>${t.subtopics.length ? ` — ${t.subtopics.map(esc).join(", ")}` : ""}</li>`).join("");
  const types = info.test.question_types.map((t) => TYPE_LABELS[t] ?? t).join(", ");
  app.innerHTML = `
    <div class="panel">
      <h2>Hello ${esc(info.person_name)}</h2>
      ${info.test.description ? md(info.test.description) : ""}
      <h3>What this assessment covers</h3><ul>${topics}</ul>
      <h3>How it works</h3>
      <ul>
        <li>You have <strong>${info.test.duration_minutes} minutes</strong>. The timer starts when you press Start and keeps running if you close the page.</li>
        <li>Questions come <strong>one at a time</strong> and adapt to your answers — they get harder or easier to find your level. You can't go back.</li>
        <li>Question types: ${esc(types)}.${info.test.followups ? " After written or coding answers you may get a short follow-up asking about your reasoning." : ""}</li>
        <li>It's fine not to know everything — answer as well as you can, and explain your reasoning where asked.</li>
        <li>Tab switches and paste events are recorded for the reviewers.</li>
      </ul>
      <div class="actions"><button class="primary" id="start">Start the assessment</button></div>
    </div>`;
  $("#start").onclick = async () => {
    $("#start").disabled = true;
    try { show(await api("/start", {})); } catch (e) { toast(e.message); $("#start").disabled = false; }
  };
}

function ended(state) {
  current = null; deadline = null; $("#timer").textContent = "";
  const why = { time_up: "Time is up.", max_questions: "You've answered all the questions.", exhausted: "You've answered all the questions.", finished_early: "You ended the assessment." }[state.end_reason] ?? "";
  app.innerHTML = `
    <div class="panel">
      <h2>Thank you — your assessment is complete</h2>
      <p>${esc(why)} Your answers have been submitted for evaluation.</p>
      <div id="report-slot" class="muted small"></div>
    </div>`;
  loadReport();
}

async function loadReport(attempt = 0) {
  const slot = $("#report-slot");
  if (!slot) return;
  try {
    const r = await api("/report");
    if (!r.ready) {
      slot.textContent = "Your report is being prepared…";
      if (attempt < 40) setTimeout(() => loadReport(attempt + 1), 3000);
      return;
    }
    slot.classList.remove("muted", "small");
    slot.innerHTML = renderReport(r);
  } catch (e) {
    slot.textContent = e.status === 403 ? "The evaluation team will share the results with you." : "";
  }
}

function renderReport(r) {
  const topics = r.topic_scores.map((t) => `
    <div><strong>${esc(t.name)}</strong> — ${t.score == null ? "not assessed" : `${t.score}/10 · ${esc(t.level)}`}
      <div class="bar"><span style="width:${(t.score ?? 0) * 10}%"></span></div></div>`).join("");
  const rep = r.report ?? {};
  const detail = (rep.topics ?? []).map((t) => `
    <h3>${esc(t.topic)}</h3><p>${esc(t.assessment)}</p>
    ${t.strengths?.length ? `<p><strong>Strengths:</strong> ${t.strengths.map(esc).join("; ")}</p>` : ""}
    ${t.gaps?.length ? `<p><strong>To improve:</strong> ${t.gaps.map(esc).join("; ")}</p>` : ""}
    ${t.design_and_best_practices ? `<p><strong>Design &amp; best practices:</strong> ${esc(t.design_and_best_practices)}</p>` : ""}`).join("");
  return `
    <h3>Your results</h3>
    <div class="score-big">${r.overall_score ?? "–"}<span class="muted" style="font-size:18px"> / 10 · ${esc(r.overall_level ?? "")}</span></div>
    <div class="grid2" style="margin-top:12px">${topics}</div>
    ${rep.summary ? `<h3>Summary</h3><p>${esc(rep.summary)}</p>` : ""}
    ${detail}
    ${rep.learning_plan?.length ? `<h3>Suggested next steps</h3><ol>${rep.learning_plan.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}`;
}

function show(state) {
  setClock(state);
  if (state.status === "ended" || !state.item) return state.status === "invited" ? refresh() : ended(state);
  current = state.item;
  const it = state.item;
  $("#progress").textContent = it.is_followup ? `Question ${it.number} · follow-up` : `Question ${it.number}`;
  app.innerHTML = `
    <div class="panel">
      <div class="muted small">${esc(it.topic)}${it.subtopic ? ` · ${esc(it.subtopic)}` : ""} · ${it.is_followup ? "Follow-up" : esc(TYPE_LABELS[it.type] ?? it.type)}</div>
      <div style="margin-top:8px">${md(it.prompt)}</div>
      <div id="answer"></div>
      <div class="actions">
        <button class="primary" id="submit">Submit answer</button>
        <button id="finish" class="danger" style="margin-left:auto">End assessment</button>
      </div>
      <div class="muted small" id="status"></div>
    </div>`;
  renderAnswer(it);
  $("#submit").onclick = submit;
  $("#finish").onclick = finish;
}

function renderAnswer(it) {
  const box = $("#answer");
  if (it.type === "mcq_single" || it.type === "mcq_multi") {
    const kind = it.type === "mcq_single" ? "radio" : "checkbox";
    box.innerHTML = (it.type === "mcq_multi" ? `<p class="muted small">Select all that apply.</p>` : "") +
      it.options.map((o, i) => `<label class="option"><input type="${kind}" name="opt" value="${i}"><span>${md(o)}</span></label>`).join("");
  } else if (it.type === "matching") {
    const opts = `<option value="">— choose —</option>` + it.right.map((r, i) => `<option value="${i}">${esc(r)}</option>`).join("");
    box.innerHTML = `<div class="table-wrap"><table>${it.left.map((l, i) => `<tr><td style="width:45%">${md(l)}</td><td><select data-left="${i}">${opts}</select></td></tr>`).join("")}</table></div>`;
  } else if (it.type === "ordering") {
    box.innerHTML = `<p class="muted small">Use the arrows to put the items in the correct order (first at the top).</p><div id="order"></div>`;
    const order = it.items.map((_, i) => i);
    const draw = () => {
      $("#order").innerHTML = order.map((idx, pos) => `
        <div class="order-item"><span>${md(it.items[idx])}</span>
          <button data-up="${pos}" ${pos === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
          <button data-down="${pos}" ${pos === order.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button></div>`).join("");
      $("#order").querySelectorAll("button").forEach((b) => (b.onclick = () => {
        const p = Number(b.dataset.up ?? b.dataset.down);
        const q = b.dataset.up !== undefined ? p - 1 : p + 1;
        [order[p], order[q]] = [order[q], order[p]];
        draw();
      }));
    };
    box.dataset.order = "";
    box.getOrder = () => [...order];
    draw();
  } else if (it.type === "coding") {
    box.innerHTML = `<label>Your solution${it.language ? ` (${esc(it.language)})` : ""}</label><textarea class="code" id="code" spellcheck="false"></textarea>`;
    const ta = $("#code");
    ta.value = it.starter_code || "";
    ta.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = ta;
      ta.setRangeText("    ", s, en, "end");
    });
  } else {
    box.innerHTML = `<label>Your answer</label><textarea id="text" rows="8" placeholder="Explain your reasoning — the why matters as much as the what."></textarea>`;
  }
}

function collect(it) {
  const box = $("#answer");
  switch (it.type) {
    case "mcq_single": { const c = box.querySelector("input:checked"); return { selected: c ? Number(c.value) : null }; }
    case "mcq_multi": return { selected: [...box.querySelectorAll("input:checked")].map((c) => Number(c.value)) };
    case "matching": return { matches: [...box.querySelectorAll("select")].map((s) => (s.value === "" ? null : Number(s.value))) };
    case "ordering": return { order: box.getOrder() };
    case "coding": return { code: $("#code").value };
    default: return { text: $("#text").value };
  }
}

function isEmpty(it, a) {
  if (it.type === "mcq_single") return a.selected == null;
  if (it.type === "mcq_multi") return !a.selected.length;
  if (it.type === "matching") return a.matches.every((m) => m == null);
  if (it.type === "coding") return !a.code.trim() || a.code.trim() === (it.starter_code || "").trim();
  if (it.type === "text") return !a.text.trim();
  return false;
}

async function submit() {
  if (busy || !current) return;
  const answer = collect(current);
  if (isEmpty(current, answer) && !confirm("Submit without an answer? You can't come back to this question.")) return;
  busy = true;
  $("#submit").disabled = true;
  $("#status").textContent = current.type === "text" || current.type === "coding" || current.is_followup ? "Evaluating your answer…" : "Saving…";
  try {
    show(await api("/answer", { item_id: current.id, ...answer }));
  } catch (e) {
    toast(e.message);
    if (e.status === 409) refresh();
    else { $("#submit").disabled = false; $("#status").textContent = ""; }
  } finally { busy = false; }
}

async function finish() {
  if (!confirm("End the assessment now? Unanswered time will not be used.")) return;
  try { ended(await api("/finish", {})); } catch (e) { toast(e.message); }
}

async function refresh() {
  try {
    const info = await api("");
    if (info.status === "invited") return intro(info);
    if (info.status === "in_progress") { $("#title").textContent = info.test.title; return show(await api("/current")); }
    $("#title").textContent = info.test.title;
    return ended(info);
  } catch (e) {
    current = null;
    app.innerHTML = `<div class="panel"><h2>Can't open this assessment</h2><p>${esc(e.message)}</p></div>`;
  }
}

if (!token) app.innerHTML = `<div class="panel"><h2>Missing invitation link</h2><p>Open the full link you were sent.</p></div>`;
else refresh();
