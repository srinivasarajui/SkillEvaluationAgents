# Skill Evaluation Agents — Requirements (v0.2)

> v0.2 replaces the v0.1 "fixed test" draft with an **adaptive, agent-conducted**
> evaluation. Decisions confirmed with the product owner are marked ✅; open items
> are listed in §11.

## 1. Purpose

A web tool where **AI agents conduct a technical evaluation** of a person on
technologies, topics and sub-topics that **we choose**. The test **adapts** to the
person: it gets harder when they do well and easier when they struggle, so it
finds their real level quickly. It checks not only *what* they know, but whether
they understand **design and best practices and why they are used**.

The result is a **score from 0 to 10** (overall and per topic) plus a **detailed
assessment report** that explains what was tested, what the person showed, and
where the gaps are.

## 2. Users and use cases ✅

| Role | Description |
|------|-------------|
| **Admin / Evaluator** | Hiring manager, tech lead or L&D owner. Defines topics, curates the question bank, creates tests, invites people, reads reports, overrides grades. |
| **Test taker** | An external **candidate** (hiring) or an internal **employee** (skill mapping / upskilling). No account: opens a private invitation link. |
| **AI agents** | *Question Generator*, *Grader / Interviewer* and *Report Writer* (§6). |

Each test has a **purpose** (`hiring` or `internal`) and a **report visibility**
setting: `evaluator` (only admins see results), `candidate_summary` (taker sees
scores and summary) or `candidate_full` (taker sees the full report). Hiring
tests default to `evaluator`; internal tests default to `candidate_full`.

## 3. Glossary

- **Topic** – a technology or area, e.g. "React", "PostgreSQL", "System Design".
- **Sub-topic** – a narrower area inside a topic, e.g. React → "Hooks", "State management", "Performance".
- **Question bank** – reusable questions tagged with topic, sub-topic, type, difficulty (1–5) and focus.
- **Focus** – what a question probes: `knowledge`, `application`, `design`, `best_practice`, `debugging`.
- **Test** – a template: chosen topics (with weights) and sub-topics, time limit, allowed question types, follow-up settings, report visibility.
- **Session** – one person's run through one test via a one-time link.
- **Item** – one question as presented inside a session (a snapshot of a bank question, or a follow-up).
- **Ability (θ)** – the engine's estimate of the person's level per topic on the difficulty scale (0.5–5.5).

## 4. Functional requirements

### 4.1 Topics and sub-topics
- **FR-1** Admin manages a two-level catalog: topics and their sub-topics (name, description). Names are unique within their parent.
- **FR-2** A topic or sub-topic used by a test or by bank questions cannot be deleted.

### 4.2 Question bank (hybrid) ✅
- **FR-3** Question types ✅: `mcq_single`, `mcq_multi`, `text` (explain / design / trade-off), `coding`, `matching`, `ordering`.
- **FR-4** Admin can create, edit and retire bank questions manually.
- **FR-5** Admin can ask the *Question Generator agent* to generate questions for a topic/sub-topic, type, difficulty and focus. Generated questions are stored with `source = ai`.
- **FR-6** Bank questions have a status: `draft` (not used in tests), `active`, `retired`. Admin-generated questions start as `draft` for review; questions generated **live during a session** (bank gap) are stored as `active` + `source = ai` and flagged for later review.
- **FR-7** Generated questions are validated for structure (e.g. MCQ has exactly one correct option for `mcq_single`; matching pairs are complete; ordering has ≥ 3 items; text/coding have a rubric and reference answer). Invalid output is rejected.
- **FR-8** Answer keys, rubrics and reference answers are **never** sent to the test taker.

### 4.3 Test definition
- **FR-9** A test has: title, description, purpose, time limit (minutes) ✅, start difficulty (default 3), maximum number of questions (safety cap, default 40), allowed question types, question source mode (`hybrid` default, `bank_only`, `ai_only`), follow-ups on/off and max follow-ups per question (default 1), report visibility.
- **FR-10** A test targets ≥ 1 topic, each with a weight and an optional subset of its sub-topics (none selected = all).
- **FR-11** Lifecycle: `draft` → `published` → `archived`. Only drafts can be edited; only published tests accept invitations.

### 4.4 Invitations
- **FR-12** Admin invites a person (name, email, kind `candidate`/`employee`) to a published test and gets a unique link that expires (default 7 days). Only a hash of the token is stored.
- **FR-13** Admin can list sessions per test and revoke an unused invitation. *(Email delivery is out of scope for v1.)*

### 4.5 Conducting the adaptive test ✅
- **FR-14** The taker sees an intro (test name, topics covered, time limit, rules: one question at a time, no going back, follow-ups may be asked) and starts when ready.
- **FR-15** **Fixed time limit** ✅: the deadline is set when the test starts and enforced on the server (30 s grace). The test ends when time is up, the question cap is reached, the bank and generator are exhausted, or the taker ends early.
- **FR-16** **One question at a time, no going back.** After each answer the engine grades it, updates the ability estimate and picks the next item.
- **FR-17** **Adaptive selection** (§5): topic by weighted round-robin; sub-topic by least coverage; difficulty from the current ability estimate; type by rotation across allowed types.
- **FR-18** **Question source** ✅ (`hybrid`): use an unused active bank question matching topic/sub-topic/type/difficulty (nearest difficulty within ±1); otherwise the *Question Generator* creates one on the spot and adds it to the bank.
- **FR-19** **Interview-style follow-ups** ✅: after a `text` or `coding` answer the *Grader / Interviewer* may propose a follow-up that probes reasoning ("Why did you choose X over Y?", "What breaks if…?"). It is asked if follow-ups are enabled, the per-question limit isn't reached and at least 2 minutes remain. Follow-ups are graded like text items, at half weight.
- **FR-20** **Coding** ✅: candidates write code in a browser editor. v1 grades it by **AI review** (correctness, edge cases, complexity, design, readability); the design allows adding sandboxed test execution later (§10).
- **FR-21** MCQ options, matching right-hand items and ordering items are **shuffled per session**; the item snapshot stores the shuffled order and the matching answer key.
- **FR-22** If AI grading fails during the test, the taker is not blocked: the item is stored as answered/ungraded, the engine continues with what it knows, and the item is graded after the session (§4.6).
- **FR-23** Integrity signals (tab blur, paste, copy, fullscreen exit) are recorded and shown to evaluators. They never change scores automatically.

### 4.6 Evaluation and scoring ✅
- **FR-24** Auto-grading: `mcq_single` (0/1), `mcq_multi` (partial: (correct picks − wrong picks) / correct count, min 0), `matching` (fraction of correct pairs), `ordering` (fraction of item pairs in the correct relative order).
- **FR-25** AI grading of `text`, `coding` and follow-ups against the rubric and reference answer → score 0–1, feedback, confidence. Answers are treated as untrusted data (prompt-injection guard).
- **FR-26** **Topic score 0–10** ✅ = the final ability estimate θ (partial-credit Rasch model, §5.2) mapped linearly from 0.5–5.5 to 0–10, one decimal. Also stored: number of items and standard error (shown as "± x").
- **FR-27** **Overall score 0–10** = weighted mean of topic scores (topics with no items are reported as "not assessed" and excluded).
- **FR-28** Level labels: 0–1.9 *Novice*, 2–3.9 *Beginner*, 4–5.9 *Intermediate*, 6–7.9 *Advanced*, 8–10 *Expert*.
- **FR-29** Sub-topic results are not scored separately ✅; they appear in the report as observations.
- **FR-30** After the session ends, a durable **evaluation workflow** runs: grade any ungraded items, compute scores, have the *Report Writer* produce the report, mark the session `evaluated`. Each step is retried; on failure the session is `failed` and the admin can re-run it.
- **FR-31** Admin can **override** any item's score; topic and overall scores are recomputed. The narrative can be regenerated on demand.

### 4.7 The assessment report
- **FR-32** The report contains:
  1. **Test scope** — what was tested: topics, sub-topics, question types and the difficulty range reached (computed, not AI-written).
  2. **Scores** — overall and per-topic 0–10, level, ± error, number of questions.
  3. **Summary** — 3–6 sentences on the overall skill profile.
  4. **Per-topic assessment** — strengths, gaps, sub-topic observations, and specifically the person's understanding of **design and best practices** (the "why").
  5. **Recommendation** — hiring: `strong_yes` / `yes` / `lean_no` / `no` (advisory); internal: a **learning plan** (prioritised next steps).
  6. **Evidence** (evaluator view) — every item with the answer, grade, AI feedback and confidence, follow-ups, and integrity events.
- **FR-33** The taker sees the report according to the test's visibility setting.

## 5. Adaptive engine

### 5.1 Selection
1. **Topic:** the topic with the lowest `(items asked + 1) / weight`.
2. **Sub-topic:** the allowed sub-topic of that topic with the fewest items (random tie-break).
3. **Difficulty:** start difficulty for a topic's first item; afterwards `round(θ + 0.3)`, clamped to 1–5 (slightly above the estimate, to find the ceiling).
4. **Type:** the allowed type with the lowest `uses / type weight` (weights: mcq_single 3, text 3, mcq_multi 2, coding 1.5, matching 1, ordering 1). Coding is skipped if fewer than 8 minutes remain.

### 5.2 Ability estimate
Partial-credit Rasch model: `P(correct | θ, d) = 1 / (1 + e^(−1.5(θ − d)))`.
θ per topic is the maximum a-posteriori estimate over a grid 0.5–5.5 (step 0.01),
with a normal prior centred on the start difficulty (σ = 1.25). Each item with score
s ∈ [0, 1] adds `w·[s·ln P + (1 − s)·ln(1 − P)]` (w = 1, follow-ups 0.5).
Standard error `= 1 / sqrt(Σ w·1.5²·P(1 − P) + 1/σ²)`. The estimate is recomputed
from the stored items on every step, so the engine itself is stateless.

## 6. AI agents and the model adapter ✅

| Agent | Job | Default |
|-------|-----|---------|
| **Question Generator** | Writes questions for a topic / sub-topic / type / difficulty / focus, avoiding duplicates. | Workers AI |
| **Grader / Interviewer** | Grades open answers against the rubric; proposes a probing follow-up. | Workers AI |
| **Report Writer** | Writes the summary, per-topic assessment, recommendation / learning plan. | Workers AI |

- **FR-34 Model adapter.** All agents call a single LLM interface. Providers:
  - `workers-ai` — **default** — Cloudflare Workers AI (`@cf/openai/gpt-oss-120b`), optionally routed through AI Gateway for logs, caching and rate limits.
  - `anthropic` — Claude through **AI Gateway** (bring your own key, a key stored in the gateway, or Unified Billing).
  - `gateway-compat` — any other provider through AI Gateway's OpenAI-compatible endpoint.
  - `mock` — deterministic output for local development and tests.
- **FR-35** The model is configured **per agent** as `provider:model`
  (`LLM_DEFAULT`, `LLM_GENERATOR`, `LLM_GRADER`, `LLM_REPORTER`), so it can change without a code change.
- **FR-36** Every agent output is validated against a schema; one corrective retry, then a typed error.

## 7. Non-functional requirements

| ID | Requirement |
|----|-------------|
| NFR-1 | **Cloudflare-only runtime**: Workers (API + static UI), D1, Workers AI, AI Gateway, Workflows, Cron Triggers. |
| NFR-2 | **Security**: admin API protected by a bearer key (`ADMIN_API_KEY`); production should add Cloudflare Access. Session endpoints are scoped by an unguessable token (only its SHA-256 is stored). Zod validation on all input; parameterised SQL only. Answer keys never leave the server. |
| NFR-3 | **Privacy**: test-taker identity (name, email) is never sent to an LLM. With `workers-ai`, data stays on Cloudflare. |
| NFR-4 | **Responsiveness**: auto-graded answers return the next question in < 1 s (bank hit); AI-graded or generated steps target < 15 s, with a visible "evaluating" state. |
| NFR-5 | **Reliability**: post-session evaluation is durable (Workflows step retries). Expired sessions are closed by a cron sweep even if the taker leaves. |
| NFR-6 | **Concurrency safety**: at most one open item per session (database constraint), so double submits can't skip or duplicate questions. |
| NFR-7 | **Testability**: automated tests run in the Workers runtime (Vitest + Miniflare) with the `mock` provider. |
| NFR-8 | **Fairness**: hiring tests should use `hybrid` or `bank_only` so candidates get comparable questions; AI-generated items are tagged for review. |

## 8. Architecture

```
 Browser: admin console (admin.html) · test UI (take.html)  — static assets
                              │
                  Cloudflare Worker (Hono)
   ┌───────────────┬──────────┴─────────┬──────────────────┬───────────────┐
 /api/admin/*   /api/session/*      Adaptive engine     Cron (*/5 min)   Workflow binding
 (bearer key)   (token)             (stateless, §5)     close expired    EvaluationWorkflow
   │               │                     │                                  │
   └───────┬───────┴─────────────────────┘                                  │
           ▼                                                                │
       D1 (topics, bank, tests, sessions, items, results, reports) ◄────────┘
           ▲
           │  Agents: Question Generator · Grader/Interviewer · Report Writer
           │                         │
           │                 LLM adapter (provider:model per agent)
           │        ┌────────────────┼──────────────────┐
           │   Workers AI (default)  AI Gateway → Anthropic   AI Gateway → other providers
```

Session state machine: `invited → in_progress → completed → evaluating → evaluated`,
side exits `revoked`, `expired`, `failed` (re-runnable).

## 9. API overview

Admin (`Authorization: Bearer <ADMIN_API_KEY>`), prefix `/api/admin`:
`topics` (CRUD, sub-topics via `parent_id`) · `questions` (bank CRUD, `POST /questions/generate`) ·
`tests` (CRUD, `/publish`, `/archive`, `/invitations`, `/sessions`) ·
`sessions/:id` (full result) · `sessions/:id/revoke` · `sessions/:id/reevaluate` · `items/:id` (override) · `config/llm` (show agent → model mapping).

Test taker, prefix `/api/session/:token`:
`GET /` (intro/status) · `POST /start` · `GET /current` (current item, time left) ·
`POST /answer` (answer current item → next item) · `POST /finish` (end early) ·
`POST /events` (integrity) · `GET /report` (if visibility allows).

## 10. Roadmap (post-v1)
- Run candidate code against hidden tests in a sandbox (Cloudflare Containers / Sandbox SDK); combine test results with AI review.
- Background pre-generation of the next item to cut latency; real-time interview over WebSockets (Durable Objects / Agents SDK).
- Grading calibration tool: compare each model's grades with human grades on a sample set to choose models per agent.
- Email invitations; SSO for admins (Cloudflare Access) and per-admin audit log; multi-tenant organisations.
- Question statistics (empirical difficulty, discrimination) to recalibrate the bank.

## 11. Open questions
1. Should the taker see their score immediately after finishing (internal tests), or only after an evaluator reviews it?
2. Is a minimum number of questions per topic needed for the score to count (e.g. ≥ 3)? v1 reports the standard error instead.
3. Retention period for answers and reports.
