# Ardhamaindha? by Vasista — Agentic architecture

Status: design, v0.3.1 (2026-12-04), revised after the assessment and feasibility reviews. Requirements: [REQUIREMENTS.md](REQUIREMENTS.md) (FR and NFR ids below refer to it).
Base: the judged "Conductor and Panel" design, changed by owner decisions B–I. Wherever an agent can do the
work with a person approving, an agent does it. Code still sets every score, and humans approve
everything that changes the bank, a test or a grade.

## 1. Overview

```
 Candidate / participant SPA                      Staff SPA (React, TanStack, shadcn)
   | /api/session/:token/*                          | /api/admin/*        | /api/agents/staff/:thread (AG-UI)
 Hono: token hash -> session id                   Hono: Better Auth session + permission check
   |                                                |                     |
   v  (getAgentByName, RPC only)                    v                     v  (getAgentByName + internal header)
 SessionAgent DO (one per session)            REST services         StaffAgent DO (one per staff thread)
  Conductor (code) --- engine: rec per topic,    (CRUD, bulk         personas: Test Builder,
   |   command lock    Rasch, autoGrade,          review, coverage,   Question Author, Copilot
   |                   guardrails, exposure       build progress)     | tools (permission-checked;
   |-- Calibrator (LLM, proposes next target)                          |  mutations need approval)
   |-- Grader || Interviewer (LLM, no tools)                           v
   |-- Question Author (live, hybrid/ai_only)                    startBankBuild() service
   |   + Scope Check (code NER + LLM judge)                          v
   v                                                              BankBuildWorkflow (WorkflowEntrypoint)
 AgentEvaluationWorkflow (AgentWorkflow<SessionAgent>)             plan > [draft > vet > persist] x batches
  grade > live-item check > second opinion (advisory)              > finalize; progress counters in D1
  > compute scores (code) > report > verify (code)
  > review gate (held tests) > publish > finalize            BankStewardAgent DO (singleton, nightly)
                        \                    |                  > BankMaintenanceWorkflow > proposals
                         D1: system of record (bank, scope, exposures, sessions, decisions, runs)
                         LLM adapter src/llm: provider:model per role (Workers AI default,
                         AI Gateway for others, mock offline)
```

Principles:
1. **D1 is the system of record.** Durable Objects hold only rebuildable working state (prefetch, decision
   drafts, conversation history). Long-job progress also lives in D1.
2. **Code computes θ, standard errors and every 0–10 score** from stored item grades (FR-26, FR-27), with one
   fixed scoring prior for every test (§4.7). Routing choices never change the scoring rule.
3. **Agents propose and code validates.** Every LLM output is schema-checked and then checked against rules,
   with a deterministic fallback. The question actually served is checked again, not only the agent's target.
4. **Scope discipline everywhere** (§6): no question, follow-up, rubric or report may assume a technology
   that the scope does not name.
5. **Answer keys never reach a browser**, and candidate text never reaches an agent that has tools.
6. **Agents are reachable only through Hono.** No agent is exposed on the SDK's default `/agents/...` routes (§10.1).

## 2. Framework and pinned versions

All versions were checked with `npm view` on 2026-12-04. Pin them exactly (no `^`), and gate every upgrade on the eval suite (§13).

**Version policy.** A package must be at least 14 days old before it is adopted. The one exception is `agents`: the owner chose the current Agents SDK (decision A), so its latest release is pinned even though it is 9 days old. Any other package that is too new waits for the phase that needs it.

| Package | Pin | Use |
|---|---|---|
| `agents` (Cloudflare Agents SDK) | **0.34.1** (2026-11-25; owner exception to the age rule) | `Agent` Durable Objects (SQLite, `schedule`, `keepAlive`, state sync), `getAgentByName`, `runWorkflow`. Import `AgentWorkflow` from `agents/workflows`; it is not exported from the root entry. Also provides `waitForApproval`, `approveWorkflow`/`rejectWorkflow`, `step.mergeAgentState`, and `createAI` from `agents/models/ai-sdk` |
| `ai` (Vercel AI SDK v7) | **7.0.177** (2026-11-18) | `streamText` tool loops for the StaffAgent only, with `toolApproval`. Use `MockLanguageModelV4` from `ai/test` offline. 7.1.0 (2026-12-03) is too new |
| `@ag-ui/cloudflare-agents` | **0.1.0** (2026-11-17) | `withAGUI(Agent)`, approval interrupts (`ApprovalStore`). Peer range `ai ^6 \|\| ^7`. 0.2.0 (2026-12-03) has the same API and is re-evaluated at the start of Phase 4 |
| `@ag-ui/client` | **1.0.5** (2026-11-17) | Staff SPA client |
| Cloudflare Workflows, D1, Workers AI, AI Gateway | platform | Already in use |

Not used: `workers-ai-provider` (npm-deprecated in favour of `createAI`), `@ai-sdk/*` provider packages (not needed, see §10), LangGraph.js and Mastra (rejected in the judged review).

Build rules:
- Keep class names when bundling (`keepNames`), because AgentWorkflow callbacks resolve the Agent by `constructor.name` and by name.
- Always address agents by name with `await getAgentByName(ns, name)` (it returns a Promise of the stub), never by raw DO id.
- Name each DO binding after its class (`SESSION_AGENT` for `SessionAgent`, and so on). `runWorkflow` finds the
  originating agent's binding by matching the binding name to the class name, exactly or kebab-equivalent; any
  other name needs `options.agentBinding`, or `runWorkflow` throws.
- Use plain DO RPC methods, not `@callable`, so the Vite build needs no decorator plugin.
- `nodejs_compat` is already enabled. The Wrangler and `Env` changes are listed in §15.1.

Structured single-shot calls (Calibrator, Grader, Author, Judge, Report Writer) keep using `runAgent` (`src/llm/router.ts`). Only the conversational StaffAgent uses the AI SDK.

## 3. Agent roster

New LLM roles are added to `AgentRole`: `calibrator`, `interviewer`, `author` (today's `generator` role, still configured by `LLM_GENERATOR`), `scope_judge`, `solver`, `estimator`, `grader_second`, `steward`, `staff`. Each one is configured by `LLM_<ROLE>`, falling back to `LLM_DEFAULT`. Every role has a deterministic `mock()`.

| Agent | Job | Runtime | Memory / state | Tools | Autonomy |
|---|---|---|---|---|---|
| **Conductor** | Runs one session as a state machine: intro, present, answer, grade, probe or select, close | `SessionAgent` DO, named by session id | D1 items and decisions. The DO holds the prefetch, the pending Calibrator decision, a command lock and the token budget. Public state `CandidateView` (no keys), server-written only | Engine, bank, exposure, specialists, `schedule` (deadline alarm), `runWorkflow` | Code: decides alone and deterministically |
| **Calibrator** | Chooses the next topic, sub-topic, type and difficulty, and when to surprise | One `runAgent` call per primary item, prepared ahead as an in-memory promise (not `queue()`) | None. Each decision is logged to `calibration_decisions` | None. It sees scores and metadata only, never answer text or identity | Validated by code. An invalid answer, a timeout or an error falls back to the engine |
| **Grader** | Gives a verdict per rubric criterion, each with a quote from the answer | `runAgent` | `grade_runs` (append-only) | None | Validated by code: quotes are checked and code computes the score. A human can override |
| **Interviewer** | Proposes at most one follow-up | Runs in parallel with the Grader | None | None | Validated by code: budget, leak check and scope check |
| **Question Author** | Clarifies the brief, then drafts questions (in bulk or live) | StaffAgent persona, BankBuildWorkflow steps, live in SessionAgent | Conversation in DO SQLite. Drafts in D1 | Scope, coverage, build tools | Drafts alone. Activation needs a human. A live item is served only to the person it was written for and stays `draft` until reviewed (§5.4) |
| **Scope Judge** | Decides whether a draft or follow-up stays within the scope | `runAgent`, a different prompt (and a different model where configured) | `questions.scope_report_json` | None | Its rejection is final for the pipeline. An admin may override with a reason |
| **Blind Solver / Difficulty Estimator** | Answers without the key; rates difficulty 1–5 | `runAgent` in BankBuildWorkflow, and post-session for live items | Columns on the question | None | Advisory for bank drafts. For a live item, a failed blind-solve removes it from scoring (§12) |
| **Second-opinion Grader** | Grades again, independently | AgentEvaluationWorkflow step | `grade_runs` | None | Advisory only: it never changes a score. A gap of more than 0.2 opens a `review_task` |
| **Report Writer** | Writes the narrative with citations | AgentEvaluationWorkflow step | `reports` | None | Prose only. Code verifies numbers and scope terms |
| **Test Builder** | Collects requirements, creates a draft test, can start a bank build | StaffAgent persona | Thread history | Catalog read, `create_draft_test`, `update_draft_test`, `start_bank_build` | Drafts alone. The build needs approval. Publishing is a human action in the console |
| **Bank Steward** | Keeps the bank healthy (§7) | `BankStewardAgent` DO (singleton), nightly `schedule`, plus BankMaintenanceWorkflow | `question_stats`, `bank_proposals` | SQL, Scope Judge, dedup, Author (refresh) | Proposals only. A human approves, in bulk |
| **StaffCopilot** | Answers questions about results and the bank; drafts overrides | StaffAgent persona | Thread history | Read tools; `propose_override` (approval) | Reads alone. Every mutation needs an approval card |

## 4. Calibrator decision loop (decision B)

**4.1 First item.** The first item is random and chosen by code, using the session's seeded RNG:
- **Topic:** weighted-random by topic weight.
- **Sub-topic:** uniform over the allowed sub-topics.
- **Type:** weighted by `TYPE_WEIGHTS` over the allowed types (coding only with at least 8 minutes left).
- **Difficulty:** `clamp(start + δ, 1, 5)`, with δ ∈ {−1, 0, +1} at probabilities {0.25, 0.5, 0.25}.

It is logged with `source = 'random'`. `start` is the test's `start_difficulty`, which is used only for routing (§4.7).

**4.2 Engine recommendation.** The engine computes a recommended difficulty for **every eligible topic**, not only for the topic it would pick:
- `rec_d[t] = clamp(round(θ_t + 0.3), 1, 5)` when topic t has at least one scored primary item; otherwise `rec_d[t] = start`.
- θ_t is the scoring estimate (§4.7), recomputed from the stored items.

It then picks its own target `rec` with today's `selectNext` rules:
- topic by lowest `(asked+1)/weight`;
- the least-covered sub-topic;
- difficulty `rec_d[topic]`;
- type by `uses/weight` rotation.

It takes the seeded RNG for tie-breaks. Today's `selectNext` computes the difficulty for the selected topic only; it is extended to return the whole `rec_d` map.

**4.3 Inputs to the Calibrator** (JSON, with no person identity, cohort, team or answer text):
- **The plan:** topics with weights, allowed sub-topics and types, and the names in the effective scope.
- **Per topic:** θ, SE, n, `rec_d[t]`, the last 5 primary items `{subtopic, type, difficulty, score}`, and the last difficulty.
- **Progress:** time left, primary items asked, the cap and the slots left (§4.5).
- **`rec`.**
- **Branch previews:** because the next θ depends on the exact score, code computes `rec_d` and the legal difficulty range per topic for the outcomes s = 0, 0.5 and 1 (`rec_d` is monotone in s).
- **Availability:** a count per eligible cell `(topic, sub-topic, type, d)` of in-scope questions this person has not seen (plus a flag saying whether the source mode can author new ones).
- **Surprise budget:** whether a surprise token is granted, which surprise sizes are allowed (§4.5 G5), and which surprises happened recently.

**4.4 Contingent decision, prepared ahead.**
- **When:** while the person is answering item *n*, the Conductor starts one Calibrator call as an **in-memory promise**, kept alive with the SDK's `keepAlive()` (or `ctx.waitUntil`). It is not put on `queue()`: queued work runs one item at a time from the alarm loop, so a slow call would delay the next one and the deadline alarm. If the DO was evicted and the promise is gone, `answer()` starts a fresh call and applies the normal waiting limit.
- **What it returns:** two branches, `{ success: Decision, struggle: Decision }`, where `Decision = {topic_id, subtopic_id, type, rel, surprise: null|'easier'|'harder'|'topic_switch'|'type_switch', reason}`. `rel ∈ {−2, −1, 0, +1, +2}` is the difficulty **relative to the post-answer `rec_d` of the chosen topic**.
- **Which branch is used:** after grading, code takes `success` if the primary item's score s ≥ 0.5 and `struggle` otherwise. It then resolves `d = rec_d'[topic] + rel` from the true post-answer state. A resolved d outside 1–5 fails G4. An ungraded item (FR-22) uses `rec`.
- **Follow-ups:** follow-ups do not change θ (§4.7), so the branch is always chosen by the parent item's score, and the resolved target does not change while a follow-up is answered.
- **Latency:** because the decision is prepared ahead, auto-graded steps stay under 1 s (NFR-4).
- **Waiting limits (real providers):** the Conductor waits at most 300 ms after an auto-grade, and at most 500 ms after an AI grade lands. Past that it falls back to `rec` with `fallback_reason = 'timeout'`.
- **Mock mode and tests:** the mock decision is computed synchronously inside `answer()`, with no promise and no waiting window, so it never times out.
- **Live authoring** (hybrid and ai_only) runs as its own in-memory promise, at most one per session, and never blocks the Calibrator.

**4.5 Guardrails.** Code computes them from the true post-answer state, and they are the same for everyone.

Definitions (n is the number of primary items including the one being chosen):
- **Weighted share** of topic t: `share_t = w_t / Σw × n`.
- **Rotation target** of type k: `target_k = TYPE_WEIGHTS_k / Σ(allowed TYPE_WEIGHTS) × n`.
- **Slots left:** `min(max_questions − primary asked, floor(seconds left / median item seconds))`. Median item seconds uses per-type defaults (mcq_single 60, mcq_multi 75, matching 90, ordering 90, text 240, coding 600), weighted by `TYPE_WEIGHTS` over the allowed types. Once the test has 30 completed sessions, its observed median replaces the default.
- **prev_d[t]:** the difficulty of the last *served* primary item in topic t, or `start` if there is none.
- **Surprise cap:** `cap(n) = 0` for n < 5, otherwise `max(1, floor(0.2·n))`.

| # | Rule |
|---|---|
| G1 | The topic is in the plan and not exhausted, and after choosing it, `asked_t + 1 ≤ floor(share_t) + 1` (at most one item ahead of its weighted share). When slots left ≤ the number of unassessed topics, an unassessed topic must be chosen |
| G2 | The sub-topic is allowed, and its count is ≤ the topic's minimum sub-topic count + 1 |
| G3 | The type is allowed. Coding only with at least 8 minutes left. `uses_k + 1 ≤ floor(target_k) + 1` |
| G4 | The difficulty is an integer from 1 to 5, and \|d − prev_d[t]\| ≤ 2. Checked on the target **and again on the served item** (§5) |
| G5 | Measured against the chosen topic's `rec_d[t]`. No surprise, `topic_switch` or `type_switch`: \|d − rec_d[t]\| ≤ 1. `easier`: d − rec_d[t] ∈ {−2, −1}. `harder`: d − rec_d[t] ∈ {+1, +2}. A step of 2 is allowed only when SE_t ≤ 0.6; otherwise only ±1. Checked on the target and again on the served item |
| G6 | A surprise needs a granted token, may not follow a surprise directly, and the surprise count after this item is ≤ cap(n). `topic_switch` must choose a topic other than `rec.topic` and the previous item's topic. `type_switch` must choose a type other than `rec.type` and the previous item's type. G1–G4 still apply to surprises |
| G7 | At least one in-scope question this person has not seen exists for the cell within the served envelope (§5.2), or the source mode allows authoring one |

**4.6 Surprise policy.**
- **When a token is granted:** for every primary item from the 5th on, `rng(seed, 'surprise', seq) < tests.surprise_rate`. The default rate is 0.15, the allowed range 0–0.30, and it is configurable per test.
- **What the agent does with it:** chooses whether to use it and which kind. The prompt asks it to spend tokens where the outcome is least predictable from the person's recent answers.
- **Expected rate:** roughly 8–15% of items from the 5th on. G6 caps them.

**4.7 Scoring and measurement effect.**
- **Fixed scoring prior.** θ is the MAP estimate with a prior N(3, 1.25), the same for every test (`scoring_version = 2`). The test's `start_difficulty`, set from seniority by the Test Builder, is used only for routing: the first item, and `rec_d` for a topic that has no items yet. The same answers to the same items therefore give the same score on a "mid" and a "senior" test.
- **Older sessions.** Sessions stored before this change carry `scoring_version = 1` (prior centred on the start difficulty) and keep it when re-evaluated, so stored scores never change silently.
- **Follow-ups** are local evidence only. They are graded and shown in the report, but they have weight 0 in θ (§6.3).
- **What surprises do to the score.** Adaptive selection, including surprises, does not bias the likelihood, because each item's difficulty enters it. But θ is a MAP estimate, and an off-target item carries less information: about 60% of an on-target item at one level away, and about 18% at two levels (P(1−P) ≈ 0.15 and 0.047 against 0.25). Less information means more shrinkage toward the prior mean and a larger SE. Surprises and off-target serves therefore add a small, draw-dependent pull toward 3.
- **Controls.** ±2 surprises are allowed only when SE_t ≤ 0.6 (G5). Served items stay within the G4/G5 envelope (§5). SE is reported per topic. The simulation gate (§13) bounds bias per θ band, not only RMSE.
- **Agent variance.** With real models, the agent's choices within ±1 are not deterministic, so two people with identical answers can take different paths and get slightly different scores. Each score is still exactly reproducible from its logged items, and the simulation gates bound the spread.

**4.8 Validation and fallback.**
1. The output is parsed with zod.
2. The chosen branch is resolved (§4.4) and checked against G1–G7.
3. Any failure leads to `final = rec` (with the RNG tie-breaks), and the failure is logged with `fallback_reason ∈ {invalid_schema, guardrail:G#, timeout, llm_error, budget_exhausted, flag_off, ungraded}`.

There is no partial clamping: code either accepts the agent's choice or uses the engine's. Fallback rates are monitored (§14). The served item is then chosen by exposure selection (§5), which can only serve a difficulty inside the G4/G5 envelope of the final target.

**4.9 Logging.** Each primary item writes one `calibration_decisions` row:
- the state (θ, SE, n per topic) and the `rec_d` map;
- `rec`, the guardrail envelope, the branch previews, the RNG draws, the agent's two branches, the branch used;
- the resolved target (`target_json`), `source ∈ {random, agent, engine}`, the surprise kind, the reason, the fallback reason and violations;
- the **served** question, its difficulty, the selection tier (§5.3) and `|served − target|`;
- `shadow = 1` when the decision was logged but not applied (§17);
- the model, the prompt version and the latency.

The evaluator's evidence view shows "engine suggested L3 · agent chose L4 (harder surprise) · served L4: *reason*". When the served difficulty differs from the target, it says so ("served L3: no unseen L4 under the cohort cap").

**4.10 Reproducibility and mock mode.**
- θ, SE and all scores are recomputed only from `session_items` (difficulty, score, weight, `scoring_version`) and never depend on the decisions.
- The item path is fully explained by the log.
- The seed is a 128-bit random value stored in `sessions.seed`. Each purpose has its own stream, derived as `sfc32(hash(seed|purpose|seq))`, for `first`, `select`, `surprise`, `exposure` and `present`.
- The mock Calibrator is a pure function of (seed, seq, state), computed synchronously. It returns `rec`. When a token is granted, it applies a surprise kind drawn from `rng(seed,'surprise-kind',seq)` (easier 30%, harder 30%, topic_switch 20%, type_switch 20%) that passes the guardrails.
- **What is deterministic.** For a given seed, answers, answer timestamps (they drive the time-based rules) and bank plus exposure snapshot, the target sequence and the served questions are identical. Under live traffic, other sessions' exposures can change which question is served, and so the later path. The log explains every step.
- **Tests.** The determinism test runs on a fixed D1 fixture. It asserts the target sequence (Calibrator plus guardrails) separately from the served questions.

## 5. Exposure control (decision C)

**5.1 Groups.**
- `cohorts`: a named drive or batch chosen at invite time, for example "Campus drive Hyderabad 2026". Hiring invitations require a cohort (the test's default cohort or one picked at invite).
- `teams`: departments. An employee's `people.team_id` is copied onto the session as `sessions.team_id`.
- A session with no cohort has E_cohort = 0, and a session with no team has E_team = 0. NULL is never counted as a shared group.

**Hard rule.** A question is never shown to the same `person_id` twice, across all of their sessions. The check is a `NOT EXISTS` on `question_exposures(person_id, question_id)`, backed by a unique index. If two concurrent sessions of the same person pick the same question, the second item insert fails on the index. Selection then runs again without that question, up to 3 times, before it moves down the fallback order. It never returns an error to the person.

**5.2 Served envelope.** Code runs selection after the target (topic, sub-topic, type, d) is final. The served difficulty must stay inside
`D = { d' ∈ 1..5 : |d' − d| ≤ 1, |d' − prev_d[t]| ≤ 2 (G4), and G5 for the target's surprise kind }`.
For a non-surprise target this means |d' − rec_d[t]| ≤ 1. For a `harder` target it means d' − rec_d[t] ∈ {+1, +2}, and for `easier`, {−2, −1}. There is no wider fallback, so every served item satisfies G4 and G5.

**5.3 Selection.** The pool is: questions eligible for the session's scope (§6.3), not seen by this person, not resting (`rest_until`, §7), in the target topic, of the target type, in the target sub-topic or an allowed sibling that still passes G2, with d' ∈ D. Within the rolling window (`tests.exposure_window_days`, default 90, the "season"), a question is **under the cap** when E_cohort < soft_cap and E_team < soft_cap, where `soft_cap = tests.exposure_soft_cap` (default 3). Difficulty comes first, then exposure. The tiers are tried in order:

| Tier | Questions |
|---|---|
| T1 | d' = d, under the cap |
| T2 | d' ∈ D, d' ≠ d, under the cap |
| T3 | d' = d, over the cap |
| T4 | d' ∈ D, d' ≠ d, over the cap |

Within a tier the lowest cost wins. Every exposure term is capped, so exposure can never outweigh difficulty:

```
cost = 0.5·[subtopic ≠ target] + min(E_cohort, soft_cap)/soft_cap + min(E_team, soft_cap)/soft_cap
     + 0.2·min(E_all / 40, 1) + 0.3·rng(seed,'exposure',seq)
```

E_cohort, E_team and E_all count exposures of the question in the window for the session's cohort, its team and everyone.

**5.4 Fallback by source mode.** The test never stalls. The same order holds in both documents:
- `bank_only`: T1 → T4, then the topic is marked exhausted.
- `hybrid`: T1 → T4, then the Question Author writes a fresh item. Reviewed bank questions, even over the cap, always come before live authoring. Then the topic is marked exhausted.
- `ai_only` (internal tests only): the Question Author writes every item. If authoring fails, the topic is marked exhausted.

When a topic is exhausted, the Conductor moves on through the normal decision. The session ends with `exhausted` only when every topic is exhausted.

**Hiring defaults.** Hiring tests default to `bank_only`. `hybrid` is allowed with a warning, and `ai_only` is not offered for hiring.

**Live-authored items** (`source = ai_live`):
- **Before showing:** they pass structural validation, the code named-entity check and the Scope Judge synchronously.
- **Storage:** they are stored as `draft`, so nobody else is served them until a reviewer approves them.
- **Scoring for this person:** they count at their stated difficulty, and a `review_task` (`kind = 'live_item'`) is opened.
- **After the session:** AgentEvaluationWorkflow runs the blind-solve and the difficulty estimate for them. If the blind-solve fails, the item is removed from scoring (`session_items.scoring_weight = 0`, logged) and a reviewer can restore it.
- **Report:** it states how many live items were scored.

**5.5 Tracking.** Each item insert writes a `question_exposures` row in the same D1 batch. A nightly roll-up fills `question_stats` with: exposures (all time and 90 days), distinct cohorts, the top cohort count, and the last exposure. The bank list and the question detail page show these numbers, with a per-cohort breakdown. E_all can also be read from `question_stats` when the live count is too slow.

## 6. Scope model and enforcement (decisions H, I)

**6.1 Model.**

| Table | Purpose |
|---|---|
| `scope_terms` | The vocabulary used for autocomplete and detection: `kind ∈ {technology, framework, library, concept}`, name, aliases, known versions, `parent_id`, and `relation ∈ {builtin, implies, ecosystem}` |
| `scope_items` | What an owner (topic, sub-topic, test topic or test) puts in or keeps out: term, optional version, `mode ∈ {include, exclude}`, note |
| `question_terms` | The terms a question uses, or assesses (`role ∈ {uses, assesses}`). `uses` covers every part of the question, including the key, the rubric and the reference answer |

Example: React has `builtin` children useState, useReducer, useContext, Context, props, lifting state up and controlled components, and `implies` JavaScript and JSX. Redux, Zustand and MobX are `ecosystem` children, so they are not allowed unless named.

**6.2 Effective scope.**
1. Start from the topic's items, plus the items of the selected sub-topics.
2. Apply the test's narrowing:
   - test-level `include` must refer to an inherited item, or pin its version (for example React → 19);
   - test-level `exclude` adds to the exclusions;
   - to widen the scope, edit the topic.
3. The allowed set is A = includes ∪ builtins(includes) ∪ implies(includes) − excludes. Exclusions always win.

The resolved scope is snapshotted into `tests.scope_snapshot_json` at publish, with a `scope_version`.

**6.3 Enforcement chain.** A draft or follow-up must pass every step to reach the bank or a candidate.
1. **Prompt.** Every generating or grading prompt carries a SCOPE block (INCLUDE / BUILT-INS / EXCLUDE) and the rule: "use only these; core built-ins of a named technology are fine; never require, mention, or use as a distractor anything else".
2. **Author self-check.** The output includes `uses[]` (terms used) and `assesses[]` (concepts tested), plus a one-line scope rationale.
3. **Code named-entity check.** Code collects mentions from the prompt, options, pairs, items, starter code, reference answer and rubric:
   - by matching aliases against the vocabulary (on word boundaries);
   - by reading package specifiers in `import`/`require`/`from` clauses.

   Any mention not in A is rejected. An unknown package specifier is also rejected.
4. **LLM Scope Judge.** Given the scope and the full question with its key, it returns `{in_scope, violations[{term, where, reason}], assumed_knowledge[]}`. It catches implicit assumptions, such as "use the store's selector". Any violation rejects the draft. In mock mode only the code check runs.
5. **Selection.** A question is eligible only if:
   - its `question_terms(uses)` ⊆ the session's allowed set;
   - and its `scope_check` is `pass` or `overridden`, or it is `pending` and passes the code check (backfilled questions, §15).

   A test that narrows away Context therefore never serves Context questions. The Calibrator's availability counts include this filter. The allowed set is passed as **one JSON parameter**, never as a list of bound parameters, because D1 allows at most 100 per statement:
   `NOT EXISTS (SELECT 1 FROM question_terms qt WHERE qt.question_id = q.id AND qt.role = 'uses' AND qt.term_id NOT IN (SELECT value FROM json_each(?)))`.
   If this becomes slow, the eligibility set can be materialised per `(test_id, scope_version)`.
6. **Grading.** Rubrics are **not** filtered at grade time. A question whose rubric needs an out-of-scope term already fails step 3 or step 5 and is never served, so an item's maximum score never changes between tests. The Grader is told: "never penalise for not mentioning an unnamed tool; judge in-scope reasoning".

   Follow-ups pass step 3 synchronously and step 4 with a 3-second budget on a small model. A late or failed judge drops the follow-up (fail closed). The total stays within NFR-4's 15 s: about 12 s for the Grader and Interviewer in parallel, plus at most 3 s.
7. **Reports.** `verify-report` runs the named-entity check on the narrative and the learning plan, and regenerates once on a violation. If it still fails, a template is used.

The owner's bug, "React state management" producing a Zustand question, is a golden case. It must be rejected at step 3 even if the model ignores the prompt.

**6.4 Admin UX.**
- Topic, sub-topic and test forms get a "Scope" panel with chip inputs, grouped by kind, with autocomplete from `scope_terms`, a version picker, and an include/exclude toggle.
- Each chip shows its built-ins on hover, and the effective scope is previewed live.
- The Question Author proposes chips ("Suggested: useReducer, lifting state up, Context; exclude: class components?"), and the admin accepts them one by one.
- A term that is not in the vocabulary becomes a draft term, which needs `topics.manage` to accept.

## 7. Bank Steward: the maintainer (decision G)

`BankStewardAgent` runs nightly (`schedule` with a cron expression) and on demand. It starts `BankMaintenanceWorkflow` (an `AgentWorkflow<BankStewardAgent>`, started with `runWorkflow`), which:

1. **Computes statistics** (`question_stats`) from graded primary items. Follow-ups and items with `scoring_weight = 0` are excluded.
   - **Respondent θ:** each respondent's leave-one-out θ, always recomputed with the fixed scoring prior (`scoring_version = 2`), whatever version their session was scored with. Mixing priors would bias b.
   - **Observed difficulty** b: a Rasch MAP fit with a prior N(label, 1), and SE(b).
   - **Facility**: the mean score.
   - **Fit:** infit and outfit mean-square from the Rasch residuals (observed minus expected score given θ). Under adaptive delivery each item is mostly given to people near its difficulty, so a raw point-biserial with θ shrinks for good items; it is not used.
   - **Compromise signal:** within a cohort, the mean residual of the later half of the item's exposures exceeds that of the earlier half by ≥ 0.15, with n ≥ 20 in each half. People doing better than expected over time suggests the item is being shared.
   - **Exposure.**
2. **Proposes changes** (`bank_proposals`), each with its evidence:

| Kind | Trigger (defaults) |
|---|---|
| `relabel` | n ≥ 15, \|b − label\| ≥ 0.75 and SE(b) < 0.5. Proposes `round(b)` |
| `rotate_out` | Over-exposed: 90-day E_cohort ≥ cap in 3 or more cohorts, or E_all_90d ≥ 40. Rests the question (`rest_until = now + exposure_window_days`); it returns automatically. It is not retired |
| `retire` | Compromise signal, misfit (outfit > 1.5 or infit > 1.3 with n ≥ 30), or open flags |
| `merge_duplicate` | Near-duplicate: Jaccard similarity ≥ 0.8 on 5-word shingles (MinHash signature stored per question) |
| `out_of_scope` | Re-check fails after a `scope_version` change or a vocabulary update |
| `refresh` | Not reviewed for 18 months, or its version terms are older than the scope's pinned version. The Author writes a replacement draft (`replaces_id`) |
| `review_key` | Blind-solve disagreement, a live item that failed its post-session blind-solve, or high outfit driven by high-θ respondents scoring 0 |
| `fill_gap` | A coverage cell is below target. Approving it starts a BankBuildWorkflow for those cells |

**Relabel policy.**
- Question difficulty is versioned: `questions.difficulty_version`, plus a `question_relabels` audit row with the old label, the new label, the evidence and the approver.
- `session_items` keep the snapshot they were served with, so past sessions are **not** rescored automatically.
- A report whose items were relabelled later shows a note.
- Staff with `sessions.review` may re-evaluate a session with `use_current_labels = true`. This is audited, and the previous scores are kept in the audit row.

3. **Coverage matrix.** `GET /api/admin/bank/coverage?testId=…` returns, for each cell (topic → sub-topic [→ concept] × level 1–5 × type):
   - active and draft counts, and the target;
   - median 90-day exposures per question, and resting counts;
   - quality signals: flags, mean |b − label|, misfit, scope failures;
   - open proposals.

   The UI renders it as a heatmap on the Muggulu dot grid: dot size shows count against target, the ring shows exposure, the kumkum mark shows flags. Clicking a cell opens its questions or a "fill" action.
   - **Target per cell:** `max(min_per_cell = 3, ceil(max over cohorts c of draws_90d(c, cell) / soft_cap))`. The cap applies per cohort, so the target comes from the largest expected per-cohort draw, not the total across cohorts.
   - **Expected per-cohort draws:** the cohort's expected sessions in 90 days (from the last 90 days, or `tests.expected_sessions_90d` for a new drive) × the cell's expected draws per session (observed, or from the simulation for a new test).
4. **Review.** Admins bulk-approve or reject proposals. Approval applies them in one D1 batch, with an audit row. Nothing changes without approval.

## 8. Question Author and BankBuildWorkflow (decisions D, G)

**8.1 Conversation.** This is a StaffAgent persona, streamed over AG-UI.
1. The admin chooses a build scope: the **whole test** (all its topics, sub-topics and allowed types), a **topic or sub-topic**, or a **question type**.
2. The Author asks up to six clarifying questions, skipping any the context already answers:
   - audience (campus, lateral, employees);
   - seniority;
   - focus areas;
   - what a good answer looks like;
   - things to avoid (these become `exclude` scope items);
   - examples: pasted samples, which are treated as data, not instructions.
3. It suggests scope chips (§6.4).
4. It proposes a **build plan**: an editable matrix of cells (scope × type × level) with counts, its spread, an estimated number of LLM calls, and the dedup baseline.
5. The admin edits the plan and clicks *Start*. This is an approval card for `start_bank_build`. The server re-validates the approved plan (the 200-question cap, the scope, the user's permissions) and never trusts values from agent state (§10.1).

**8.2 Spreads.** The difficulty spread is one parameter of the run, and levels are mixed inside each batch:

| Mode | Example | Allocation |
|---|---|---|
| `range` | "1–5", 20 questions | Uniform over the levels |
| `explicit` | "2×L2, 3×L3, 2×L4" | Exact counts |
| `balanced` | "Balanced for this test's start level" | Discretised normal, centred on `start_difficulty`, σ = 1 (10 at start 3 → 1/2/4/2/1) |
| `gaps` | "Fill gaps" | Coverage deficits from §7 |

Counts are spread across topics (by test weight), sub-topics (evenly), types (by `TYPE_WEIGHTS`) and levels, using largest-remainder apportionment, with at least one per selected cell when the total allows. A run is capped at 200 questions.

**8.3 Workflow.** `BankBuildWorkflow` is a plain `WorkflowEntrypoint` (binding `BANK_BUILD_WORKFLOW`), in every phase. It needs no agent callback, because its progress lives in D1. Every build goes through one service function, `startBankBuild(env, plan, requestedBy)`, whether it comes from the REST UI, an approved StaffAgent tool call or an approved `fill_gap` proposal. There is therefore no later re-basing of the class, and no in-flight instance breaks on deploy.

**Batches.** A batch holds at most 5 questions of one topic and one type; sub-topics and levels may be mixed. Each batch takes 3 steps:
1. `plan` (code): expand the plan into B batches and write a `bank_builds` row with `total` and `batches`.
2. `draft-<b>` (LLM plus code): one Author call writes the batch. Each question carries its target level, and the prompt shows level anchors for all five levels, so the levels contrast with each other. In the same step, code runs:
   - structural validation (FR-7);
   - the named-entity scope check;
   - near-duplicate detection against the bank and the run (MinHash ≥ 0.8 rejects);
   - normalisation.
3. `vet-<b>` (LLM): for the survivors, it runs the following. A retry repeats all three, which is acceptable for a build.
   - **Scope Judge.**
   - **Blind solver,** which answers without the key. For auto-graded types, its answer must match the key. For text and coding, its answer is graded against the rubric, and a score below 0.7 marks the key `disputed`.
   - **Difficulty estimator,** which rates the level 1–5. If |estimate − target| ≥ 2, the question is flagged `level_mismatch` and the estimate is kept as a suggestion.
4. `persist-<b>` (code): insert the drafts with `build_id`, signals and `question_terms`. In the same D1 batch, update the `bank_builds` counters (`made`, `rejected_json`, `flagged`, `batches_done`).
5. `finalize`: write a summary (made, rejected by reason, flagged) and set the status.

**Step budget.** Steps = 2 + 3·B. The `plan` step enforces 2 + 3·B ≤ 1,000, below the Workflows limit of 1,024 steps. With the 200-question cap, B ≤ 200, so a run takes at most 602 steps. A larger plan, if the cap is ever raised, is split into several chained instances (`bank_builds.parent_build_id`).

**Progress.** D1 `bank_builds` is the only source of progress. The Builds page and the build card in the Question Author thread poll `GET /api/admin/bank/builds/:id` (TanStack Query `refetchInterval` of 2 s while the build is running). The run can be cancelled from the UI; this terminates the instance and keeps the drafts persisted so far.

**Scope re-check (Phase 1).** `ScopeRecheckWorkflow` (a plain `WorkflowEntrypoint`, binding `SCOPE_RECHECK_WORKFLOW`) re-checks existing questions in batches of 20. Each batch runs the code check and the Scope Judge, then writes `scope_check`, `scope_checked_version` and `question_terms`. It runs after the backfill, and again whenever a topic's scope or the vocabulary changes, until the Steward takes the job over in Phase 5.

**8.4 Review.**
- A Drafts view, filterable by build and signal, shows each draft with: scope ✓, blind-solve ✓/✗, estimated level against its label, nearest duplicate, and the terms it uses.
- Bulk actions: *Approve all passing*, approve, reject (`retired`, `retired_reason='rejected_draft'`), edit (an inline editor, which re-runs the code checks on save), and accept the suggested level.
- Live-authored items (`ai_live`) appear in the same view, with the session's blind-solve result.
- Approving needs `questions.review`.

## 9. Test Builder (decision E)

This is a StaffAgent persona.

1. **It collects, in order** (asking only for what is missing):
   - role and purpose;
   - seniority, which sets the start difficulty used for routing (junior 2, mid 3, senior 4). It does not change how answers are scored (§4.7);
   - topics and weights, chosen from the catalog (a missing topic is proposed for approval);
   - scope chips per topic;
   - duration;
   - question types;
   - follow-ups (on/off, maximum);
   - report visibility (the purpose sets the default);
   - default cohort (required for hiring tests);
   - source mode: the default is set by purpose, `bank_only` for hiring and `hybrid` for internal tests. `ai_only` is not offered for hiring;
   - surprise rate and exposure cap (defaults, shown).
2. **It creates the draft:** it summarises the test as a card and calls `create_draft_test`. Drafts are allowed without approval.
3. **It checks the bank:** it runs the coverage check for the draft and offers "generate 40 questions, balanced around L3". That is an approval card for `start_bank_build`.
4. **A person publishes:** the admin reviews the draft in the Tests editor and publishes it. No agent tool publishes.

## 10. StaffAgent, AG-UI and approvals

- **Agent class:** `StaffAgent extends withAGUI(Agent<Env, ThreadState>)`, with one instance per thread, named `${userId}:${threadId}`. Hono serves `/api/agents/staff/:threadId` only after a Better Auth session check and the `agents.use` permission. It then forwards the request to `(await getAgentByName(env.STAFF_AGENT, name)).fetch(req)`.
- **Model loop:** a `streamText` loop with a cap of 10 steps. Model objects come from `createAI({ binding: env.AI, gateway })` only, so no `@ai-sdk/*` provider package is needed:
  - `workers-ai:@cf/…` → `ai('@cf/…')`;
  - `anthropic:<model>` → `ai('anthropic/<catalog id>')`, through AI Gateway's catalog. The catalog spelling can differ from the vendor's (`claude-opus-4.8`, not `claude-opus-4-8`), so `src/llm/models.ts` keeps an explicit mapping table and fails at startup on an unmapped id;
  - `gateway-compat:<author>/<model>` → `ai('<author>/<model>')`;
  - `mock` → `MockLanguageModelV4`.
- **Tool permissions:** every tool re-checks the caller's permission when it runs, and carries an idempotency key.
- **Approvals:** mutating tools are listed in `toolApproval`, and AG-UI shows each one as an approval card. The DO records which calls it paused, so a client cannot approve a call the model never made.
- **Long jobs:** they hand off to Workflows through `startBankBuild` (bank builds) or `BankStewardAgent` (maintenance). Their progress is read from D1 by polling (§8.3). AG-UI is not used for progress: `withAGUI` sends `STATE_SNAPSHOT` events only during a run, and its client connection closes when the run ends.
- **Thread list:** threads are listed from D1 `agent_threads`. The history lives in DO SQLite and is deleted 180 days after the thread's last activity.
- **Candidates:** they are never shown LLM-built UI. Their UI is the server-built `CandidateView`.

**10.1 Agent surface security.**
- **No default routes.** `routeAgentRequest` is never called, so no agent is reachable at `/agents/<class>/<name>`. Agents are reached only through `getAgentByName` after Hono's token or Better Auth checks.
- **Forwarded requests.** For forwarded HTTP or WebSocket requests, Hono adds an internal header carrying an HMAC of the agent name and a timestamp, signed with a Worker secret. `onRequest`/`onConnect` reject a request without a valid header. RPC calls need no header, because only the Worker holds the DO bindings.
- **SessionAgent.** It accepts no client WebSockets in v1; the candidate API is REST. If WebSockets are added later:
  - `shouldConnectionBeReadonly` returns true;
  - `validateStateChange` throws for any source other than `'server'`;
  - `static options = { sendIdentityOnConnect: false }`.
- **StaffAgent state is client-writable.** `withAGUI` adopts the client-sent `RunAgentInput.state` when it differs from the last synced copy. Authoritative data is therefore kept out of `state`:
  - the user id comes from the DO name;
  - permissions are re-read from D1 on every tool call;
  - approved build plans and bound test ids live in DO SQLite tables or D1.

  Every value from an approval card is re-validated on the server (the 200-question cap, the scope, the permissions).

## 11. Session flow, end to end

1. The SPA calls `GET /api/session/:token`. Hono hashes the token, loads the session, and routes by `sessions.runtime`. For `shadow` and `agent` it calls `(await getAgentByName(env.SESSION_AGENT, session.id)).intro()`. For `classic` it calls today's service.
2. **`start()`:**
   - writes the seed, the deadline and `scoring_version = 2`;
   - sets `schedule(deadline + 30 s, 'timeUp')`, with the cron as a backstop;
   - picks the random first item (§4.1) and runs exposure selection (§5);
   - calls `present()` with `rng(seed,'present',seq)`;
   - inserts the item and its exposure;
   - starts the Calibrator's contingent decision and the prefetch as in-memory promises (§4.4);
   - returns the public item.
3. **`answer()`:** a **per-session command lock** serialises commands. A Durable Object does not serialise async RPC calls (its input gate closes only during storage operations), so the lock is explicit:
   - **In-memory lock:** a promise chain, so a second command waits for the first.
   - **Persisted state:** before any LLM call, the Conductor writes `phase = 'grading'` with the item id and seq to DO storage. A second `answer()` for the same item, a retry or a call after a wake-up reads that state and returns the current status (`evaluating`), not a second grade.
   - **Backstop:** D1's `uq_items_open` and the status-guarded `UPDATE`s stay in place.
   - `blockConcurrencyWhile` is never used around LLM calls, because it would block every request and has a 30 s limit.

   Grading then runs:
   - **Auto-graded:** `autoGrade`.
   - **Open answers:** the Grader and the Interviewer run in parallel (about 12 s). Code computes the score. Failures are stored ungraded (FR-22).

   `answer()` also re-checks the deadline itself, so a late `timeUp` alarm cannot extend the test.
4. **Follow-up gate:** a follow-up is asked only if it is enabled, under budget, with at least 2 minutes left, under the cap, and it passes the leak and scope checks (§6.3 step 6). Otherwise the Conductor resolves the Calibrator branch from the primary item's score (§4.4), validates it and runs exposure selection (§5).
5. **End:** finish, time-up alarm, cap or exhaustion all call `endAndEvaluate({ reason, regrade })` on the DO. It skips the open item, sets the session `completed`, and starts `runWorkflow('AGENT_EVALUATION_WORKFLOW', …)`.

**Every** evaluation start for a `shadow` or `agent` session goes through `(await getAgentByName(env.SESSION_AGENT, id)).endAndEvaluate(...)`. That includes the cron sweep (`closeExpiredSessions`), the participant's finish and the admin re-evaluate/regrade endpoint. An `AgentWorkflow` started any other way throws at startup, because it needs the agent context that only `runWorkflow` provides. Classic sessions keep calling `env.EVALUATION_WORKFLOW.create()`.

## 12. AgentEvaluationWorkflow

`AgentEvaluationWorkflow extends AgentWorkflow<SessionAgent>` is a **new class with its own binding** (`AGENT_EVALUATION_WORKFLOW`). The classic `EvaluationWorkflow` class and its `EVALUATION_WORKFLOW` binding stay unchanged until no classic instance is left, including instances parked at a gate. Its steps:
1. `prepare`
2. `grade-<item>`, a fan-out over items
3. `live-check-<item>`, for live-authored items only (§5.4): blind-solve and difficulty estimate. A failed blind-solve sets `scoring_weight = 0` and updates the `live_item` review task
4. `second-opinion-<item>`, run when confidence < 0.6, a quote check failed, an injection flag is set, or (configurable, default on) the test is a hiring test
5. `compare` (code): the second opinion is **advisory**. The primary grade stands; a gap of more than 0.2 opens a `review_task`. Grades are never averaged
6. `compute-scores` (code)
7. `write-report`
8. `verify-report` (code: numbers and scope)
9. `gate` (see below)
10. `publish`
11. `finalize`

The effective grade is chosen in this order: human, primary AI, auto. A human override recomputes the scores.

**Review gate.**
- **Which tests:** `tests.hold_for_review` (default on for hiring, off for internal) decides whether the gate holds.
- **Held tests:** when review tasks are open, the report is not released to anyone but evaluators until a reviewer resolves them and approves through the DO's `approveWorkflow`.
- **Tests that are not held:** the report is released at once with the primary grades and marked "pending review". When a task is resolved, the scores are recomputed.
- **Timeout:** the gate waits with `waitForApproval(step, { timeout: '7 days' })` inside a try/catch. On timeout, the report is released with the primary grades, the session is marked `release_state = 'released_unreviewed'`, and the review tasks stay open. A gate timeout never marks the session `failed`; only a step that keeps failing does.
- **Rejection:** a reviewer's rejection (`WorkflowRejectedError`) means "re-grade". It leaves the session in `evaluating` with its tasks open.

## 13. Fairness, safety and prompt injection

- **Untrusted text:** candidate answers are untrusted. They are fenced, and only the Grader, Interviewer and second Grader read them, none of which has tools. Injection-like text raises a flag, a second opinion and a review.
- **What the Calibrator sees:** never answer text, identity, cohort, team or test-taker kind. Group data is used only in code (exposure).
- **Same rules for everyone:** guardrails, the scoring prior and surprise rates are identical for every taker. Every decision is logged and explained.
- **Integrity events** never change a score (FR-23).
- **Pasted material:** examples an admin pastes into the Question Author are treated as data. Staff agents run with the user's permissions, and every mutation needs approval.
- **Answer keys** stay in D1 and in grader inputs. A contract test checks every outbound HTTP, WebSocket and AG-UI frame of `CandidateView` for key fields.
- **No personal data in prompts:** person identity is never sent to an LLM (NFR-3).

**Evals and golden sets.** These run offline in CI with `mock`, and nightly through AI Gateway against real models. Changing the model for a role must pass them.

| Set | Gate |
|---|---|
| Scope (≥ 60 cases, including React state management → Zustand rejected, useReducer accepted, "React + Redux Toolkit" → Redux accepted, "no class components") | 100% rejection of out-of-scope cases by the code check plus the Judge; false rejects ≤ 5% |
| Calibrator simulation: 200 simulated Rasch takers per θ band (0.5-wide bands from 1 to 5) | RMSE(θ̂) ≤ 1.1 × engine-only; in every band, \|mean(θ̂ − θ)\| with surprises on minus the same with engine-only ≤ 0.1; guardrail violations accepted = 0 (on targets and on served items); \|served − target\| = 0 for ≥ 90% of items and never > 1; fallback < 10%; surprises 5–20% of items from the 5th on; a **direction predictor** (next difficulty up after s ≥ 0.5, down otherwise), measured on non-fallback agent decisions, is right < 70% of the time |
| Grader: human-graded answers | MAE ≤ 0.12; QWK ≥ 0.75; injection cases graded on their content |
| Author | Blind-solve pass ≥ 90%; estimated level within ±1 of the target ≥ 85% |
| Report | Numbers match; no out-of-scope terms; no identity speculation |
| Mock determinism (fixed D1 fixture) | Same seed, answers and timestamps give the same target sequence and the same served questions; no key leaks |

## 14. Observability and cost

- **Call log:** `agent_runs` records, for every LLM call: role, model, prompt version, input hash, tokens, latency, outcome and session/build id.
- **AI Gateway metadata** carries a hashed session id only.
- **Dashboards:**
  - Calibrator fallback rate by reason, surprise rate and guardrail violations;
  - the distribution of |served − target| and the selection tier;
  - the live-authoring rate and the live items removed from scoring;
  - scope rejections by step;
  - review-gate timeouts;
  - cost per session and per build.
- **Per-session token budget:** when it runs out, the session continues bank-only with engine-only selection and no follow-ups.
- **Calibrator cost:** one small call per primary item (about 1.5k tokens in, 150 out), so give `LLM_CALIBRATOR` a small, fast model.
- **Build cost:** shown before approval, as calls per batch × batches.

## 15. Data model changes (migration `0003_agentic.sql`, or the next free number)

```sql
CREATE TABLE cohorts (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, kind TEXT NOT NULL DEFAULT 'drive'
  CHECK (kind IN ('drive','batch','other')), starts_on TEXT, ends_on TEXT, description TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE teams (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, parent_id TEXT REFERENCES teams(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
ALTER TABLE people ADD COLUMN team_id TEXT REFERENCES teams(id);
ALTER TABLE sessions ADD COLUMN cohort_id TEXT REFERENCES cohorts(id);
ALTER TABLE sessions ADD COLUMN team_id TEXT REFERENCES teams(id);
ALTER TABLE sessions ADD COLUMN seed TEXT;
ALTER TABLE sessions ADD COLUMN runtime TEXT NOT NULL DEFAULT 'classic'
  CHECK (runtime IN ('classic','shadow','agent'));                               -- fixed at start()
ALTER TABLE sessions ADD COLUMN scoring_version INTEGER NOT NULL DEFAULT 1;      -- 2 = fixed prior N(3,1.25), follow-ups weight 0
ALTER TABLE sessions ADD COLUMN release_state TEXT;                              -- held|released|released_unreviewed
ALTER TABLE session_items ADD COLUMN scoring_weight REAL;                        -- NULL = default by kind; 0 = excluded (logged)
ALTER TABLE tests ADD COLUMN runtime TEXT;                                       -- NULL = follow AGENT_RUNTIME
ALTER TABLE tests ADD COLUMN default_cohort_id TEXT REFERENCES cohorts(id);
ALTER TABLE tests ADD COLUMN surprise_rate REAL NOT NULL DEFAULT 0.15;
ALTER TABLE tests ADD COLUMN exposure_window_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE tests ADD COLUMN exposure_soft_cap INTEGER NOT NULL DEFAULT 3;
ALTER TABLE tests ADD COLUMN expected_sessions_90d INTEGER;
ALTER TABLE tests ADD COLUMN hold_for_review INTEGER;                            -- NULL = purpose default (hiring 1, internal 0)
ALTER TABLE tests ADD COLUMN scope_snapshot_json TEXT;
ALTER TABLE topics ADD COLUMN scope_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE scope_terms (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('technology','framework','library','concept')),
  name TEXT NOT NULL, aliases_json TEXT NOT NULL DEFAULT '[]', versions_json TEXT NOT NULL DEFAULT '[]',
  parent_id TEXT REFERENCES scope_terms(id), relation TEXT CHECK (relation IN ('builtin','implies','ecosystem')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','draft')), UNIQUE (kind, name));
CREATE TABLE scope_items (id TEXT PRIMARY KEY, owner_kind TEXT NOT NULL CHECK (owner_kind IN ('topic','test','test_topic')),
  owner_id TEXT NOT NULL, term_id TEXT NOT NULL REFERENCES scope_terms(id), version TEXT,
  mode TEXT NOT NULL DEFAULT 'include' CHECK (mode IN ('include','exclude')), note TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0, UNIQUE (owner_kind, owner_id, term_id));
CREATE TABLE question_terms (question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES scope_terms(id), role TEXT NOT NULL CHECK (role IN ('uses','assesses')),
  PRIMARY KEY (question_id, term_id, role));
CREATE INDEX idx_question_terms_term ON question_terms(term_id);

-- questions: status CHECK stays (draft/active/retired); a rejected draft is retired with a reason.
ALTER TABLE questions ADD COLUMN build_id TEXT;
ALTER TABLE questions ADD COLUMN scope_check TEXT NOT NULL DEFAULT 'pending';   -- pending|pass|fail|overridden
ALTER TABLE questions ADD COLUMN scope_checked_version INTEGER;
ALTER TABLE questions ADD COLUMN scope_report_json TEXT;
ALTER TABLE questions ADD COLUMN blind_solve TEXT;                               -- pass|fail|disputed|skipped
ALTER TABLE questions ADD COLUMN est_difficulty INTEGER;
ALTER TABLE questions ADD COLUMN difficulty_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE questions ADD COLUMN rest_until TEXT;                                -- rotate_out: not served before this time
ALTER TABLE questions ADD COLUMN minhash TEXT;
ALTER TABLE questions ADD COLUMN replaces_id TEXT REFERENCES questions(id);
ALTER TABLE questions ADD COLUMN retired_reason TEXT;
ALTER TABLE questions ADD COLUMN reviewed_by TEXT;
ALTER TABLE questions ADD COLUMN reviewed_at TEXT;
CREATE TABLE question_relabels (id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  old_difficulty INTEGER NOT NULL, new_difficulty INTEGER NOT NULL, version INTEGER NOT NULL, proposal_id TEXT,
  evidence_json TEXT NOT NULL, approved_by TEXT NOT NULL, created_at TEXT NOT NULL);

CREATE TABLE question_exposures (id INTEGER PRIMARY KEY AUTOINCREMENT, question_id TEXT NOT NULL REFERENCES questions(id),
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, cohort_id TEXT, team_id TEXT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, item_id TEXT NOT NULL, exposed_at TEXT NOT NULL);
CREATE UNIQUE INDEX uq_exposure_person ON question_exposures(person_id, question_id);
CREATE INDEX idx_exposure_question ON question_exposures(question_id, exposed_at);   -- E_all and the FK
CREATE INDEX idx_exposure_cohort ON question_exposures(cohort_id, question_id, exposed_at);
CREATE INDEX idx_exposure_team ON question_exposures(team_id, question_id, exposed_at);
CREATE INDEX idx_exposure_session ON question_exposures(session_id);
CREATE TABLE question_stats (question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE, n INTEGER NOT NULL DEFAULT 0,
  facility REAL, obs_difficulty REAL, obs_se REAL, infit REAL, outfit REAL, compromise_json TEXT,
  exposures_all INTEGER NOT NULL DEFAULT 0, exposures_90d INTEGER NOT NULL DEFAULT 0, cohorts_90d INTEGER NOT NULL DEFAULT 0,
  last_exposed_at TEXT, updated_at TEXT);

CREATE TABLE bank_builds (id TEXT PRIMARY KEY, requested_by TEXT NOT NULL, thread_id TEXT, test_id TEXT, scope_json TEXT NOT NULL,
  spread_json TEXT NOT NULL, plan_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running'
  CHECK (status IN ('running','completed','cancelled','failed')), total INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0, batches_done INTEGER NOT NULL DEFAULT 0, made INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0, rejected_json TEXT NOT NULL DEFAULT '{}', parent_build_id TEXT REFERENCES bank_builds(id),
  workflow_id TEXT, created_at TEXT NOT NULL, updated_at TEXT, finished_at TEXT);
CREATE TABLE bank_proposals (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN
  ('fill_gap','relabel','rotate_out','retire','merge_duplicate','out_of_scope','refresh','review_key')),
  question_id TEXT REFERENCES questions(id), payload_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','applied','superseded')),
  run_id TEXT, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL);

CREATE TABLE calibration_decisions (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  item_id TEXT, state_json TEXT NOT NULL, rec_json TEXT NOT NULL, rec_d_json TEXT NOT NULL, envelope_json TEXT NOT NULL,
  previews_json TEXT, rng_json TEXT NOT NULL, agent_json TEXT, branch TEXT, target_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('random','agent','engine')), shadow INTEGER NOT NULL DEFAULT 0,
  surprise TEXT, reason TEXT, fallback_reason TEXT, violations_json TEXT,
  served_question_id TEXT, served_difficulty INTEGER, served_tier TEXT,               -- what was actually served
  model TEXT, prompt_version TEXT, latency_ms INTEGER, created_at TEXT NOT NULL, PRIMARY KEY (session_id, seq));
CREATE TABLE agent_runs (id TEXT PRIMARY KEY, role TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT, input_hash TEXT,
  session_id TEXT, build_id TEXT, thread_id TEXT, tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER,
  outcome TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE grade_runs (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES session_items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('primary','second','human')), criteria_json TEXT, score REAL, confidence REAL,
  agent_run_id TEXT, created_at TEXT NOT NULL);
CREATE TABLE review_tasks (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item_id TEXT, kind TEXT NOT NULL CHECK (kind IN ('grade_gap','injection','quote_failure','live_item','other')),
  detail_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE agent_threads (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  persona TEXT NOT NULL CHECK (persona IN ('copilot','test_builder','question_author')), title TEXT NOT NULL DEFAULT '',
  test_id TEXT, created_at TEXT NOT NULL, last_active_at TEXT NOT NULL);
```

`calibration_decisions.target_json` is the resolved target, and the `served_*` columns are what was actually served. In shadow mode (`shadow = 1`) the agent's branches and their validation are logged in `agent_json` and `violations_json`, while `target_json` and `served_*` hold the engine's target and the item served from it.

**Backfill.**
- Existing `session_items` with a `question_id` become exposures (`INSERT OR IGNORE`, because older data may hold repeats for one person).
- Existing questions are given `scope_check = 'pending'`.
- Phase 1 runs `ScopeRecheckWorkflow` (§8.3) over them at once; it does not wait for the Steward.
- Until it has checked a question, a `pending` question stays eligible if it passes the code named-entity check against the session's allowed set. Adding scope chips to a topic therefore never empties it.
- Existing sessions keep `scoring_version = 1`.

**New permissions** (to be added to the catalog by the accounts owner): `questions.review`, `cohorts.manage`, `teams.manage`, `agents.use`.

**15.1 Wrangler and Env changes.** Added to `wrangler.jsonc` in the phase that needs them. Binding names match class names, so `runWorkflow` can find the originating agent.

```jsonc
"durable_objects": { "bindings": [
  { "name": "SESSION_AGENT",      "class_name": "SessionAgent" },        // Phase 3
  { "name": "STAFF_AGENT",        "class_name": "StaffAgent" },          // Phase 4
  { "name": "BANK_STEWARD_AGENT", "class_name": "BankStewardAgent" }     // Phase 5
]},
"migrations": [                                     // append-only; tags are unique and never edited
  { "tag": "v1-session-agent", "new_sqlite_classes": ["SessionAgent"] },        // Phase 3
  { "tag": "v2-staff-agent",   "new_sqlite_classes": ["StaffAgent"] },          // Phase 4
  { "tag": "v3-bank-steward",  "new_sqlite_classes": ["BankStewardAgent"] }     // Phase 5
],
"workflows": [
  { "name": "skill-evaluation-workflow",  "binding": "EVALUATION_WORKFLOW",        "class_name": "EvaluationWorkflow" },       // existing, unchanged
  { "name": "scope-recheck-workflow",     "binding": "SCOPE_RECHECK_WORKFLOW",     "class_name": "ScopeRecheckWorkflow" },     // Phase 1
  { "name": "bank-build-workflow",        "binding": "BANK_BUILD_WORKFLOW",        "class_name": "BankBuildWorkflow" },        // Phase 2
  { "name": "agent-evaluation-workflow",  "binding": "AGENT_EVALUATION_WORKFLOW",  "class_name": "AgentEvaluationWorkflow" },  // Phase 3
  { "name": "bank-maintenance-workflow",  "binding": "BANK_MAINTENANCE_WORKFLOW",  "class_name": "BankMaintenanceWorkflow" }   // Phase 5
],
"vars": { "AGENT_RUNTIME": "off", "LLM_CALIBRATOR": "", "LLM_INTERVIEWER": "", "LLM_SCOPE_JUDGE": "", "LLM_SOLVER": "",
          "LLM_ESTIMATOR": "", "LLM_GRADER_SECOND": "", "LLM_STEWARD": "", "LLM_STAFF": "" }
```

`src/env.ts` gains the matching typings: `DurableObjectNamespace<SessionAgent>` and the others, `Workflow<…>` for each new workflow, `AGENT_RUNTIME: 'off' | 'shadow' | 'on'`, the `LLM_*` strings and the internal-header secret (a Worker secret, not a var). Every DO and workflow class is exported from `src/index.ts`. The Vitest worker config reads `wrangler.jsonc`, so a binding without an exported class fails the tests.

## 16. API and route changes

These are added under `src/routes` after the accounts and React work lands. Existing routes keep working.

| Route | Purpose |
|---|---|
| `GET/POST /api/admin/scope-terms`, `GET/PUT /api/admin/topics/:id/scope`, `GET/PUT /api/admin/tests/:id/scope`, `GET /api/admin/tests/:id/scope/effective` | Scope model |
| `GET/POST/PATCH /api/admin/cohorts`, `/api/admin/teams` | Groups. `POST /tests/:id/invitations` accepts `cohortId` and `teamId`; a hiring invitation without a cohort is rejected |
| `POST/GET /api/admin/bank/builds`, `GET /bank/builds/:id` (polled for progress), `POST /bank/builds/:id/cancel` | Bank builds |
| `GET /api/admin/bank/drafts`, `POST /api/admin/questions/bulk` (approve, reject, retire, relabel) | Review |
| `GET /api/admin/bank/coverage`, `GET /api/admin/questions/:id/exposure` | Matrix and stats |
| `GET /api/admin/bank/proposals`, `POST /bank/proposals/bulk`, `POST /bank/steward/run`, `POST /bank/scope-recheck` | Maintainer |
| `GET /api/admin/sessions/:id/calibration`, `GET/POST /api/admin/review-tasks`, `POST /sessions/:id/release` | Evidence and gates. Release approves the DO's workflow gate |
| `POST /api/admin/sessions/:id/reevaluate` | Kept. For `shadow` and `agent` sessions it calls the DO's `endAndEvaluate`, never the workflow binding |
| `GET/POST /api/admin/agent-threads`, `/api/agents/staff/:threadId` (AG-UI) | Staff agents |
| `POST /api/admin/questions/generate` | Kept. It becomes a one-cell build |

The candidate API is unchanged.

## 17. Phased migration

Work starts after the accounts and React work merges.
- **Every phase:** the `mock` path keeps working, every existing test stays green, and new tests are added.
- **The switch:** `AGENT_RUNTIME = off | shadow | on` (env), with a per-test override. At `start()` the session's `runtime` is set once to `classic`, `shadow` or `agent`, and never changes, even when the flag is flipped mid-session.
  - `classic`: today's Worker path and `EvaluationWorkflow`.
  - `shadow`: the session runs in `SessionAgent`. The Calibrator runs and its decisions are validated and logged with `shadow = 1`, but selection is forced to the engine's recommendation. Evaluation runs in `AgentEvaluationWorkflow`.
  - `agent`: the full agent runtime.

| Phase | Ships |
|---|---|
| 0 | Migration 0003; `invokeAgent` wrapper and `agent_runs`; new roles; seeded RNG and `sessions.seed` in the classic path; **scoring version 2** (fixed prior, follow-ups weight 0) for new sessions; exposure logging and the per-person hard rule (with re-selection on conflict); cohorts and teams in the invite flow |
| 1 | Scope model and enforcement (chips UI, vocabulary seed, code check, Scope Judge, grader and report rules, golden set) and the one-off **`ScopeRecheckWorkflow`** over existing questions. This fixes the owner's bug first |
| 2 | Multi-level `BankBuildWorkflow` (plain `WorkflowEntrypoint`, permanent), drafts with bulk review, coverage matrix (read-only), tiered exposure-aware selection (§5) |
| 3 | `SessionAgent` (command lock, alarms, in-memory prefetch, Calibrator in `shadow`, then `on` per test after the simulation gate passes); criterion Grader; the new `AgentEvaluationWorkflow` class and binding, with second opinions and gates. The classic `EvaluationWorkflow` stays until its instances drain |
| 4 | `StaffAgent` with AG-UI (re-evaluate `@ag-ui/cloudflare-agents` 0.2.0 first): Question Author conversation, Test Builder, Copilot |
| 5 | Bank Steward statistics and proposals (once there are enough responses); it takes over scope re-checks |
| 6 | Voice (later) |

## 18. Open questions

1. When the bank is short for one person in a `bank_only` test, should the per-person rule be relaxed (for example, a retake after 12 months)? The default is no.
2. *(Resolved in v0.3.1.)* Hiring tests default to `bank_only`; `hybrid` is allowed with a warning; `ai_only` is not offered for hiring. Live items are never served to anyone else before review.
3. Should embeddings (Vectorize) supplement MinHash for near-duplicate detection, and with which model?
4. Should the Calibrator's reason be visible to the test taker in full reports? The recommendation is evaluator-only.
5. Who curates the scope vocabulary, and should there be a shared seed list per ecosystem?
6. Should test-level scope be allowed to widen a topic scope with a warning, rather than requiring a topic edit?
7. *(Resolved in v0.3.1.)* Package age: 14 days minimum, with `agents` as the owner's named exception (§2).
8. Should the fixed scoring prior (N(3, 1.25)) be revisited per topic once enough data exists, for example centred on the topic's population mean?
