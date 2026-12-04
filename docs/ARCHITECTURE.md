# Ardhamaindha? by Vasista — Agentic architecture

Status: design, v0.3 (2026-12-04). Requirements: [REQUIREMENTS.md](REQUIREMENTS.md) (FR and NFR ids below refer to it).
Base: the judged "Conductor and Panel" design, changed by owner decisions B–I. Wherever an agent can do the
work with a person approving, an agent does it. Code still sets every score, and humans approve
everything that changes the bank, a test or a grade.

## 1. Overview

```
 Candidate / participant SPA                      Staff SPA (React, TanStack, shadcn)
   | /api/session/:token/*                          | /api/admin/*        | /api/agents/staff/:thread (AG-UI)
 Hono: token hash -> session id                   Hono: Better Auth session + permission check
   |                                                |                     |
   v                                                v                     v
 SessionAgent DO (one per session)            REST services         StaffAgent DO (one per staff thread)
  Conductor (code) --- engine: selectNext,       (CRUD, bulk         personas: Test Builder,
   |                   Rasch, autoGrade,          review, coverage)   Question Author, Copilot
   |                   guardrails, exposure                            | tools (permission-checked;
   |-- Calibrator (LLM, proposes next target)                          |  mutations need approval)
   |-- Grader || Interviewer (LLM, no tools)                           v
   |-- Question Author (live, hybrid/ai_only)                    BankBuildWorkflow (AgentWorkflow)
   |   + Scope Check (code NER + LLM judge)                       plan > author > validate > scope
   v                                                              > dedup > blind-solve > estimate > drafts
 EvaluationWorkflow (AgentWorkflow<SessionAgent>)
  grade > second opinion > reconcile (code) > human gate     BankStewardAgent DO (singleton, nightly)
  > compute scores (code) > report > verify (code) > finalize   > BankMaintenanceWorkflow > proposals
                        \                    |                  /
                         D1: system of record (bank, scope, exposures, sessions, decisions, runs)
                         LLM adapter src/llm: provider:model per role (Workers AI default,
                         AI Gateway for others, mock offline)
```

Principles:
1. **D1 is the system of record.** Durable Objects hold only rebuildable working state (prefetch, decision
   drafts, conversation history).
2. **Code computes θ, standard errors and every 0–10 score** from stored item grades (FR-26, FR-27).
3. **Agents propose and code validates.** Every LLM output is schema-checked and then checked against rules,
   with a deterministic fallback.
4. **Scope discipline everywhere** (§6): no question, follow-up, rubric or report may assume a technology
   that the scope does not name.
5. **Answer keys never reach a browser**, and candidate text never reaches an agent that has tools.

## 2. Framework and pinned versions

All versions were checked with `npm view` on 2026-12-04. Pin them exactly (no `^`), and gate every upgrade on the eval suite (§13).

| Package | Pin | Use |
|---|---|---|
| `agents` (Cloudflare Agents SDK) | **0.34.1** (2026-11-25) | `Agent` Durable Objects (SQLite, `schedule`, `queue`, state sync), `getAgentByName`, `runWorkflow`. Import `AgentWorkflow` from `agents/workflows`; it is not exported from the root entry. Also provides `waitForApproval`, `approveWorkflow`/`rejectWorkflow`, `reportProgress`, `step.mergeAgentState`, and `createAI` from `agents/models/ai-sdk` |
| `ai` (Vercel AI SDK v7) | **7.0.177** (2026-11-18) | `streamText` tool loops for the StaffAgent only, with `toolApproval`. Use `MockLanguageModelV4` from `ai/test` offline. 7.1.0 (2026-12-03) is too new |
| `@ag-ui/cloudflare-agents` | **0.2.0** (2026-12-03) | `withAGUI(Agent)`, approval interrupts. It is pinned for Phase 4: re-verify then. 0.1.0 also exports `withAGUI` and is the fallback |
| `@ag-ui/client` | **1.0.5** (2026-11-17) | Staff SPA client |
| Cloudflare Workflows, D1, Workers AI, AI Gateway | platform | Already in use |

Not used: `workers-ai-provider` (npm-deprecated in favour of `createAI`), LangGraph.js and Mastra (rejected in the judged review).

Build rules:
- Keep class names when bundling (`keepNames`), because AgentWorkflow callbacks resolve the Agent by `constructor.name` and by name.
- Always address agents by name, never by raw DO id.
- Use plain DO RPC methods, not `@callable`, so the Vite build needs no decorator plugin.
- `nodejs_compat` is already enabled.

Structured single-shot calls (Calibrator, Grader, Author, Judge, Report Writer) keep using `runAgent` (`src/llm/router.ts`). Only the conversational StaffAgent uses the AI SDK.

## 3. Agent roster

New LLM roles are added to `AgentRole`: `calibrator`, `interviewer`, `author` (today's `generator` role, still configured by `LLM_GENERATOR`), `scope_judge`, `solver`, `estimator`, `grader_second`, `steward`, `staff`. Each one is configured by `LLM_<ROLE>`, falling back to `LLM_DEFAULT`. Every role has a deterministic `mock()`.

| Agent | Job | Runtime | Memory / state | Tools | Autonomy |
|---|---|---|---|---|---|
| **Conductor** | Runs one session as a state machine: intro, present, answer, grade, probe or select, close | `SessionAgent` DO, named by session id | D1 items and decisions. The DO holds the prefetch, the pending Calibrator decision and the token budget. Public state `CandidateView` (no keys) | Engine, bank, exposure, specialists, `schedule` (deadline alarm), `queue`, `runWorkflow` | Code: decides alone and deterministically |
| **Calibrator** | Chooses the next topic, sub-topic, type and difficulty, and when to surprise | One `runAgent` call per primary item, prepared ahead in `queue` | None. Each decision is logged to `calibration_decisions` | None. It sees scores and metadata only, never answer text or identity | Validated by code. An invalid answer, a timeout or an error falls back to the engine |
| **Grader** | Gives a verdict per rubric criterion, each with a quote from the answer | `runAgent` | `grade_runs` (append-only) | None | Validated by code: quotes are checked and code computes the score. A human can override |
| **Interviewer** | Proposes at most one follow-up | Runs in parallel with the Grader | None | None | Validated by code: budget, leak check and scope check |
| **Question Author** | Clarifies the brief, then drafts questions (in bulk or live) | StaffAgent persona, BankBuildWorkflow steps, live in SessionAgent | Conversation in DO SQLite. Drafts in D1 | Scope, coverage, build tools | Drafts alone. Activation needs a human. Live items are `ai_live`, flagged for review |
| **Scope Judge** | Decides whether a draft or follow-up stays within the scope | `runAgent`, a different prompt (and a different model where configured) | `questions.scope_report_json` | None | Its rejection is final for the pipeline. An admin may override with a reason |
| **Blind Solver / Difficulty Estimator** | Answers without the key; rates difficulty 1–5 | `runAgent` in BankBuildWorkflow | Columns on the question | None | Advisory signals for the reviewer |
| **Second-opinion Grader** | Grades again, independently | EvaluationWorkflow step | `grade_runs` | None | Never changes a score. A gap of more than 0.2 opens a `review_task` |
| **Report Writer** | Writes the narrative with citations | EvaluationWorkflow step | `reports` | None | Prose only. Code verifies numbers and scope terms |
| **Test Builder** | Collects requirements, creates a draft test, can start a bank build | StaffAgent persona | Thread history | Catalog read, `create_draft_test`, `update_draft_test`, `start_bank_build` | Drafts alone. The build needs approval. Publishing is a human action in the console |
| **Bank Steward** | Keeps the bank healthy (§7) | `BankStewardAgent` DO (singleton), nightly `schedule`, plus BankMaintenanceWorkflow | `question_stats`, `bank_proposals` | SQL, Scope Judge, dedup, Author (refresh) | Proposals only. A human approves, in bulk |
| **StaffCopilot** | Answers questions about results and the bank; drafts overrides | StaffAgent persona | Thread history | Read tools; `propose_override` (approval) | Reads alone. Every mutation needs an approval card |

## 4. Calibrator decision loop (decision B)

**4.1 First item.** The first item is random and chosen by code, using the session's seeded RNG:
- **Topic:** weighted-random by topic weight.
- **Sub-topic:** uniform over the allowed sub-topics.
- **Type:** weighted by `TYPE_WEIGHTS` over the allowed types (coding only with at least 8 minutes left).
- **Difficulty:** `clamp(start + δ, 1, 5)`, with δ ∈ {−1, 0, +1} at probabilities {0.25, 0.5, 0.25}.

It is logged with `source = 'random'`.

**4.2 Engine recommendation.** Today's `selectNext` stays unchanged as the recommendation (`rec`):
- topic by lowest `(asked+1)/weight`;
- the least-covered sub-topic;
- difficulty `round(θ+0.3)` clamped to 1–5, or the start difficulty for a topic's first item;
- type by `uses/weight` rotation.

It takes the seeded RNG for tie-breaks.

**4.3 Inputs to the Calibrator** (JSON, with no person identity, cohort, team or answer text):
- **The plan:** topics with weights, allowed sub-topics and types, and the names in the effective scope.
- **Per topic:** θ, SE, n, the last 5 primary items `{subtopic, type, difficulty, score}`, and the last difficulty.
- **Progress:** time left, primary items asked and the cap.
- **`rec`.**
- **The guardrail envelope** (below).
- **Availability:** a count per eligible cell `(topic, sub-topic, type, d)` of in-scope questions this person has not seen (plus a flag saying whether the source mode can author new ones).
- **Surprise budget:** whether a surprise token is granted, and which surprises happened recently.

**4.4 Contingent decision, prepared ahead.**
- **When:** while the person is answering item *n*, the Conductor queues one Calibrator call.
- **What it returns:** two branches, `{ success: Decision, struggle: Decision }`, where `Decision = {topic_id, subtopic_id, type, difficulty, surprise: null|'easier'|'harder'|'topic_switch'|'type_switch', reason}`.
- **Which branch is used:** when the answer is graded, code takes `success` if s ≥ 0.5 and `struggle` otherwise. An ungraded item (FR-22) uses `rec`.
- **Latency:** because the decision is prepared ahead, auto-graded steps stay under 1 s (NFR-4).
- **Waiting limits:** the Conductor waits at most 300 ms after an auto-grade, and at most 500 ms after an AI grade lands. Past that it falls back to `rec`.
- **After a follow-up:** the prepared decision is re-validated against the state after the follow-up. If it no longer passes, a fresh call is prepared while the follow-up is being answered.

**4.5 Guardrails.** Code computes them from the true post-answer state, and they are the same for everyone:

| # | Rule |
|---|---|
| G1 | The topic is in the plan and not exhausted, and choosing it does not put the topic more than one item ahead of its weighted share. When the primary slots left ≤ the number of unassessed topics, an unassessed topic must be chosen |
| G2 | The sub-topic is allowed, and its count is ≤ the topic's minimum sub-topic count + 1 |
| G3 | The type is allowed. Coding only with at least 8 minutes left. The type's count is ≤ its rotation target + 1 |
| G4 | The difficulty is an integer from 1 to 5, and differs by at most 2 from the previous primary difficulty in that topic (or from the start difficulty) |
| G5 | Without a surprise: \|d − rec.d\| ≤ 1. With `easier`: d − rec.d ∈ {−2, −1}. With `harder`: d − rec.d ∈ {+1, +2}. G4 still applies |
| G6 | A surprise needs a granted token, may not follow a surprise directly, and surprises stay at ≤ 20% of primary items so far (rounded up) |
| G7 | At least one in-scope question this person has not seen exists for the cell at d ± 1, or the source mode allows authoring one |

**4.6 Surprise policy.**
- **When a token is granted:** for every primary item after the second, `rng(seed, 'surprise', seq) < tests.surprise_rate`. The default rate is 0.15, the allowed range 0–0.30, and it is configurable per test.
- **What the agent does with it:** chooses whether to use it and which kind. The prompt asks it to spend tokens where the outcome is least predictable from the person's recent answers.
- **Expected rate:** roughly 8–15% of items are surprises. G6 caps them at 20%.
- **Why this does not bias the score:** the Rasch MAP estimate uses each item's difficulty, so an easier or harder item only changes how much information is gained, not the scoring rule. The report lists surprise items in the evidence.

**4.7 Validation and fallback.**
1. The output is parsed with zod.
2. The chosen branch is checked against G1–G7.
3. Any failure leads to `final = rec` (with the RNG tie-breaks), and the failure is logged with `fallback_reason ∈ {invalid_schema, guardrail:G#, timeout, llm_error, budget_exhausted, flag_off, ungraded}`.

There is no partial clamping: code either accepts the agent's choice or uses the engine's. Fallback rates are monitored (§14).

**4.8 Logging.** Each primary item writes one `calibration_decisions` row:
- the state (θ, SE, n per topic);
- `rec`, the guardrail envelope, the RNG draws, the agent's two branches, the branch used;
- `final`, `source ∈ {random, agent, engine}`, the surprise kind, the reason, the fallback reason and violations;
- the model, the prompt version and the latency.

The evaluator's evidence view shows "engine suggested L3 · agent chose L4 (harder surprise): *reason*".

**4.9 Reproducibility and mock mode.**
- θ, SE and all scores are recomputed only from `session_items` (difficulty, score, weight) and never depend on the decisions.
- The item path is fully explained by the log.
- The seed is a 128-bit random value stored in `sessions.seed`. Each purpose has its own stream, derived as `sfc32(hash(seed|purpose|seq))`, for `first`, `select`, `surprise`, `exposure` and `present`.
- The mock Calibrator is a pure function of (seed, seq, state). It returns `rec`. When a token is granted, it applies a surprise kind drawn from `rng(seed,'surprise-kind',seq)` (easier 30%, harder 30%, topic_switch 20%, type_switch 20%) that passes the guardrails.
- Same seed plus same answers gives an identical item sequence. A test asserts this.

## 5. Exposure control (decision C)

**Groups.**
- `cohorts`: a named drive or batch chosen at invite time, for example "Campus drive Hyderabad 2026".
- `teams`: departments. An employee's `people.team_id` is copied onto the session as `sessions.team_id`.

**Hard rule.** A question is never shown to the same `person_id` twice, across all of their sessions. The check is a `NOT EXISTS` on `question_exposures(person_id, question_id)`.

**Selection score.** Code runs it after the target is final. The candidate pool is:
- active, in-scope for the session (§6.4), not yet seen by this person;
- in the target topic;
- matching the sub-topic or one of its siblings;
- of the target type or another allowed type;
- with |d − target| ≤ 1.

Within the rolling window (`tests.exposure_window_days`, default 90, the "season"), it picks the lowest:

```
cost = 2.0·|q.d − d| + 0.5·[type ≠ target] + 0.5·[subtopic ≠ target]
     + 1.0·E_cohort + 1.0·E_team + 0.1·E_all
     + 3.0·[E_cohort ≥ soft_cap OR E_team ≥ soft_cap] + 0.3·rng(seed,'exposure',seq)
```

Here E_* counts exposures of q in the window for the session's cohort, its team and everyone, and `soft_cap` is `tests.exposure_soft_cap` (default 3).

**Soft-limit fallback.** The test never stalls. The steps are tried in order:
1. the pool above;
2. d ± 2 and any allowed sub-topic of the topic;
3. `hybrid` or `ai_only`: the Question Author writes a fresh item (scope-checked, §6), stored as `ai_live`;
4. `bank_only`: the least-exposed question the person has not seen, over the cap;
5. the topic is marked exhausted and the Conductor moves on.

The session ends with `exhausted` only when every topic is exhausted.

**Tracking.** Each item insert writes a `question_exposures` row in the same D1 batch. A nightly roll-up fills `question_stats` with: exposures (all time and 90 days), distinct cohorts, the top cohort count, and the last exposure. The bank list and the question detail page show these numbers, with a per-cohort breakdown.

## 6. Scope model and enforcement (decisions H, I)

**6.1 Model.**

| Table | Purpose |
|---|---|
| `scope_terms` | The vocabulary used for autocomplete and detection: `kind ∈ {technology, framework, library, concept}`, name, aliases, known versions, `parent_id`, and `relation ∈ {builtin, implies, ecosystem}` |
| `scope_items` | What an owner (topic, sub-topic, test topic or test) puts in or keeps out: term, optional version, `mode ∈ {include, exclude}`, note |
| `question_terms` | The terms a question uses, or assesses (`role ∈ {uses, assesses}`) |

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
5. **Selection.** A question is eligible only if its `question_terms(uses)` ⊆ the session's allowed set. A test that narrows away Context therefore never serves Context questions. The Calibrator's availability counts include this filter.
6. **Grading.** Rubrics are filtered to in-scope criteria, and the Grader is told: "never penalise for not mentioning an unnamed tool; judge in-scope reasoning". Follow-ups pass steps 3 and 4, or are dropped.
7. **Reports.** `verify-report` runs the named-entity check on the narrative and the learning plan, and regenerates once on a violation. If it still fails, a template is used.

The owner's bug, "React state management" producing a Zustand question, is a golden case. It must be rejected at step 3 even if the model ignores the prompt.

**6.4 Admin UX.**
- Topic, sub-topic and test forms get a "Scope" panel with chip inputs, grouped by kind, with autocomplete from `scope_terms`, a version picker, and an include/exclude toggle.
- Each chip shows its built-ins on hover, and the effective scope is previewed live.
- The Question Author proposes chips ("Suggested: useReducer, lifting state up, Context; exclude: class components?"), and the admin accepts them one by one.
- A term that is not in the vocabulary becomes a draft term, which needs `topics.manage` to accept.

## 7. Bank Steward: the maintainer (decision G)

`BankStewardAgent` runs nightly (`schedule` with a cron expression) and on demand. It starts `BankMaintenanceWorkflow`, which:

1. **Computes statistics** (`question_stats`) from graded items:
   - **Observed difficulty** b: a Rasch MAP fit with each respondent's leave-one-out θ, and a prior N(label, 1).
   - **Facility**: the mean score.
   - **Discrimination**: the point-biserial correlation between item score and θ.
   - **Exposure.**
2. **Proposes changes** (`bank_proposals`), each with its evidence:

| Kind | Trigger (defaults) |
|---|---|
| `relabel` | n ≥ 15, \|b − label\| ≥ 0.75 and SE(b) < 0.5. Proposes `round(b)` |
| `retire` | Over-exposed (90-day E_cohort ≥ cap in 3 or more cohorts, or E_all ≥ 40), discrimination < 0.1 with n ≥ 30, or open flags |
| `merge_duplicate` | Near-duplicate: Jaccard similarity ≥ 0.8 on 5-word shingles (MinHash signature stored per question) |
| `out_of_scope` | Re-check fails after a `scope_version` change or a vocabulary update |
| `refresh` | Not reviewed for 18 months, or its version terms are older than the scope's pinned version. The Author writes a replacement draft (`replaces_id`) |
| `review_key` | Blind-solve disagreement, or many high-θ respondents scoring 0 |
| `fill_gap` | A coverage cell is below target. Approving it starts a BankBuildWorkflow for those cells |

3. **Coverage matrix.** `GET /api/admin/bank/coverage?testId=…` returns, for each cell (topic → sub-topic [→ concept] × level 1–5 × type):
   - active and draft counts, and the target;
   - median 90-day exposures per question;
   - quality signals: flags, mean |b − label|, scope failures;
   - open proposals.

   The UI renders it as a heatmap on the Muggulu dot grid: dot size shows count against target, the ring shows exposure, the kumkum mark shows flags. Clicking a cell opens its questions or a "fill" action.
   - **Target per cell:** `max(min_per_cell = 3, ceil(expected_draws_90d / soft_cap))`.
   - **Expected draws:** from the last 90 days of draws, or from `tests.expected_sessions_90d`.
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
5. The admin edits the plan and clicks *Start*. This is an approval card for `start_bank_build`.

**8.2 Spreads.** The difficulty spread is one parameter of the run, and levels are mixed inside each batch:

| Mode | Example | Allocation |
|---|---|---|
| `range` | "1–5", 20 questions | Uniform over the levels |
| `explicit` | "2×L2, 3×L3, 2×L4" | Exact counts |
| `balanced` | "Balanced for this test's start level" | Discretised normal, centred on `start_difficulty`, σ = 1 (10 at start 3 → 1/2/4/2/1) |
| `gaps` | "Fill gaps" | Coverage deficits from §7 |

Counts are spread across topics (by test weight), sub-topics (evenly), types (by `TYPE_WEIGHTS`) and levels, using largest-remainder apportionment, with at least one per selected cell when the total allows. A run is capped at 200 questions.

**8.3 Workflow.** `BankBuildWorkflow extends AgentWorkflow<BankStewardAgent>`. The singleton bank agent starts every build, whether it comes from the REST UI, a StaffAgent tool or an approved `fill_gap` proposal. Its `onWorkflowProgress` hook updates its own state (for the Builds page) and forwards progress by RPC to the requesting thread's StaffAgent. In Phase 2, before the agents exist, the same steps run as a plain `WorkflowEntrypoint` that writes progress to `bank_builds`.

The workflow takes one step per batch. A batch is at most 5 questions of the same sub-topic and type, mixed levels allowed. A 200-question run therefore stays well under the 1,024-step limit.

1. `plan` (code): expand the plan into batches and write a `bank_builds` row.
2. `author-<b>` (LLM): one call writes the batch. Each question carries its target level, and the prompt shows level anchors for all five levels, so the levels contrast with each other.
3. `check-<b>` (code):
   - structural validation (FR-7);
   - the named-entity scope check;
   - near-duplicate detection against the bank and the run (MinHash ≥ 0.8 rejects);
   - normalisation.
4. `judge-<b>` (LLM): the Scope Judge.
5. `solve-<b>` (LLM): the blind solver answers without the key.
   - **Auto-graded types:** its answer must match the key.
   - **Text and coding:** its answer is graded against the rubric. A score below 0.7 marks the key `disputed`.
6. `estimate-<b>` (LLM plus code): the estimator rates the level 1–5. If |estimate − target| ≥ 2, the question is flagged `level_mismatch` and the estimate is kept as a suggestion.
7. `persist-<b>` (code): insert the drafts with `build_id`, signals and `question_terms`.
8. `finalize`: write a summary (made, rejected by reason, flagged).

**Progress.** After each step, `reportProgress({done,total,rejected})` updates the Builds page and the requesting thread live (§8.3). The run can be cancelled from the UI; this terminates the instance and keeps the drafts made so far.

**8.4 Review.**
- A Drafts view, filterable by build and signal, shows each draft with: scope ✓, blind-solve ✓/✗, estimated level against its label, nearest duplicate, and the terms it uses.
- Bulk actions: *Approve all passing*, approve, reject (`retired`, `retired_reason='rejected_draft'`), edit (an inline editor, which re-runs the code checks on save), and accept the suggested level.
- Approving needs `questions.review`.

## 9. Test Builder (decision E)

This is a StaffAgent persona.

1. **It collects, in order** (asking only for what is missing):
   - role and purpose;
   - seniority, which maps to the start difficulty (junior 2, mid 3, senior 4);
   - topics and weights, chosen from the catalog (a missing topic is proposed for approval);
   - scope chips per topic;
   - duration;
   - question types;
   - follow-ups (on/off, maximum);
   - report visibility (the purpose sets the default);
   - default cohort;
   - source mode (hybrid by default; it recommends bank_only for large hiring drives);
   - surprise rate and exposure cap (defaults, shown).
2. **It creates the draft:** it summarises the test as a card and calls `create_draft_test`. Drafts are allowed without approval.
3. **It checks the bank:** it runs the coverage check for the draft and offers "generate 40 questions, balanced around L3". That is an approval card for `start_bank_build`.
4. **A person publishes:** the admin reviews the draft in the Tests editor and publishes it. No agent tool publishes.

## 10. StaffAgent, AG-UI and approvals

- **Agent class:** `StaffAgent extends withAGUI(Agent<Env, ThreadState>)`, with one instance per thread, named `${userId}:${threadId}`. Hono serves `/api/agents/staff/:threadId` only after a Better Auth session check and the `agents.use` permission.
- **Model loop:** a `streamText` loop with a cap of 10 steps. Model objects come from the provider:model adapter: `createAI({ binding: env.AI, gateway })` for Workers AI, provider model objects through AI Gateway for the others, and `MockLanguageModelV4` for the mock.
- **Tool permissions:** every tool re-checks the caller's permission when it runs, and carries an idempotency key.
- **Approvals:** mutating tools are listed in `toolApproval`, and AG-UI shows each one as an approval card. The DO records which calls it paused, so a client cannot approve a call the model never made.
- **Long jobs:** they hand off to Workflows through `BankStewardAgent`. Progress forwarded to the thread updates its state, which AG-UI streams as STATE_DELTA.
- **Thread list:** threads are listed from D1 `agent_threads`. The history lives in DO SQLite and is deleted 180 days after the thread's last activity.
- **Candidates:** they are never shown LLM-built UI. Their UI is the server-built `CandidateView`.

## 11. Session flow, end to end

1. The SPA calls `GET /api/session/:token`. Hono hashes the token, loads the session, and routes by the `sessions.runtime` flag. In agent mode it calls `getAgentByName(env.SESSION_AGENT, session.id).intro()`.
2. **`start()`:**
   - writes the seed and the deadline;
   - sets `schedule(deadline + 30 s, 'timeUp')`, with the cron as a backstop;
   - picks the random first item (§4.1) and runs exposure selection;
   - calls `present()` with `rng(seed,'present',seq)`;
   - inserts the item and its exposure;
   - queues the Calibrator's contingent decision and the prefetch of both candidate items;
   - returns the public item.
3. **`answer()`:** the DO serialises calls, so a double submit returns the current state.
   - **Auto-graded:** `autoGrade`.
   - **Open answers:** the Grader and the Interviewer run in parallel (about 12 s). Code computes the score. Failures are stored ungraded (FR-22).
4. **Follow-up gate:** a follow-up is asked only if it is enabled, under budget, with at least 2 minutes left, under the cap, and it passes the leak and scope checks. If it is not asked, the Conductor takes the Calibrator branch, validates it and selects the question by exposure.
5. **End:** finish, time-up alarm, cap or exhaustion. The open item is skipped, the session becomes `completed`, and `runWorkflow('EVALUATION_WORKFLOW')` starts evaluation.

## 12. EvaluationWorkflow

`EvaluationWorkflow extends AgentWorkflow<SessionAgent>`. Its steps:
1. `prepare`
2. `grade-<item>`, a fan-out over items
3. `second-opinion-<item>`, run when confidence < 0.6, a quote check failed, an injection flag is set, or (configurable) the test is a hiring test
4. `reconcile` (code): if the two grades are within 0.2, they are averaged; otherwise a `review_task` is opened
5. `compute-scores` (code)
6. `write-report`
7. `verify-report` (code: numbers and scope)
8. `gate`: `waitForApproval(step, {timeout:'7 days'})` when review tasks are open or the report needs releasing
9. `publish`
10. `finalize`

The effective grade is chosen in this order: human, reconciled, primary, auto. A human override recomputes the scores. In classic mode, today's `WorkflowEntrypoint` keeps running, with `step.waitForEvent` for the gate.

## 13. Fairness, safety and prompt injection

- **Untrusted text:** candidate answers are untrusted. They are fenced, and only the Grader, Interviewer and second Grader read them, none of which has tools. Injection-like text raises a flag, a second opinion and a review.
- **What the Calibrator sees:** never answer text, identity, cohort, team or test-taker kind. Group data is used only in code (exposure).
- **Same rules for everyone:** guardrails and surprise rates are identical for every taker. Every decision is logged and explained.
- **Integrity events** never change a score (FR-23).
- **Pasted material:** examples an admin pastes into the Question Author are treated as data. Staff agents run with the user's permissions, and every mutation needs approval.
- **Answer keys** stay in D1 and in grader inputs. A contract test checks every outbound HTTP, WebSocket and AG-UI frame of `CandidateView` for key fields.
- **No personal data in prompts:** person identity is never sent to an LLM (NFR-3).

**Evals and golden sets.** These run offline in CI with `mock`, and nightly through AI Gateway against real models. Changing the model for a role must pass them.

| Set | Gate |
|---|---|
| Scope (≥ 60 cases, including React state management → Zustand rejected, useReducer accepted, "React + Redux Toolkit" → Redux accepted, "no class components") | 100% rejection of out-of-scope cases by the code check plus the Judge; false rejects ≤ 5% |
| Calibrator simulation: 200 simulated Rasch takers per θ band | RMSE(θ̂) ≤ 1.1 × engine-only; guardrail violations accepted = 0; fallback < 10%; surprises 5–20%; a next-difficulty predictor from the last answer is right < 70% of the time |
| Grader: human-graded answers | MAE ≤ 0.12; QWK ≥ 0.75; injection cases graded on their content |
| Author | Blind-solve pass ≥ 90%; estimated level within ±1 of the target ≥ 85% |
| Report | Numbers match; no out-of-scope terms; no identity speculation |
| Mock determinism | Same seed and same answers give the same path; no key leaks |

## 14. Observability and cost

- **Call log:** `agent_runs` records, for every LLM call: role, model, prompt version, input hash, tokens, latency, outcome and session/build id.
- **AI Gateway metadata** carries a hashed session id only.
- **Dashboards:** Calibrator fallback rate by reason, surprise rate, guardrail violations, live-authoring rate, scope rejections by step, cost per session and per build.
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
ALTER TABLE sessions ADD COLUMN runtime TEXT NOT NULL DEFAULT 'classic';          -- classic | agent
ALTER TABLE tests ADD COLUMN runtime TEXT;                                       -- NULL = follow AGENT_RUNTIME
ALTER TABLE tests ADD COLUMN default_cohort_id TEXT REFERENCES cohorts(id);
ALTER TABLE tests ADD COLUMN surprise_rate REAL NOT NULL DEFAULT 0.15;
ALTER TABLE tests ADD COLUMN exposure_window_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE tests ADD COLUMN exposure_soft_cap INTEGER NOT NULL DEFAULT 3;
ALTER TABLE tests ADD COLUMN expected_sessions_90d INTEGER;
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

-- questions: status CHECK stays (draft/active/retired); a rejected draft is retired with a reason.
ALTER TABLE questions ADD COLUMN build_id TEXT;
ALTER TABLE questions ADD COLUMN scope_check TEXT NOT NULL DEFAULT 'pending';   -- pending|pass|fail|overridden
ALTER TABLE questions ADD COLUMN scope_checked_version INTEGER;
ALTER TABLE questions ADD COLUMN scope_report_json TEXT;
ALTER TABLE questions ADD COLUMN blind_solve TEXT;                               -- pass|fail|disputed|skipped
ALTER TABLE questions ADD COLUMN est_difficulty INTEGER;
ALTER TABLE questions ADD COLUMN minhash TEXT;
ALTER TABLE questions ADD COLUMN replaces_id TEXT REFERENCES questions(id);
ALTER TABLE questions ADD COLUMN retired_reason TEXT;
ALTER TABLE questions ADD COLUMN reviewed_by TEXT;
ALTER TABLE questions ADD COLUMN reviewed_at TEXT;

CREATE TABLE question_exposures (id INTEGER PRIMARY KEY AUTOINCREMENT, question_id TEXT NOT NULL REFERENCES questions(id),
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, cohort_id TEXT, team_id TEXT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, item_id TEXT NOT NULL, exposed_at TEXT NOT NULL);
CREATE UNIQUE INDEX uq_exposure_person ON question_exposures(person_id, question_id);
CREATE INDEX idx_exposure_cohort ON question_exposures(cohort_id, question_id, exposed_at);
CREATE INDEX idx_exposure_team ON question_exposures(team_id, question_id, exposed_at);
CREATE TABLE question_stats (question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE, n INTEGER NOT NULL DEFAULT 0,
  facility REAL, obs_difficulty REAL, obs_se REAL, discrimination REAL, exposures_all INTEGER NOT NULL DEFAULT 0,
  exposures_90d INTEGER NOT NULL DEFAULT 0, cohorts_90d INTEGER NOT NULL DEFAULT 0, last_exposed_at TEXT, updated_at TEXT);

CREATE TABLE bank_builds (id TEXT PRIMARY KEY, requested_by TEXT NOT NULL, thread_id TEXT, test_id TEXT, scope_json TEXT NOT NULL,
  spread_json TEXT NOT NULL, plan_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running'
  CHECK (status IN ('running','completed','cancelled','failed')), made INTEGER NOT NULL DEFAULT 0,
  rejected_json TEXT NOT NULL DEFAULT '{}', workflow_id TEXT, created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE bank_proposals (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN
  ('fill_gap','relabel','retire','merge_duplicate','out_of_scope','refresh','review_key')),
  question_id TEXT REFERENCES questions(id), payload_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','applied','superseded')),
  run_id TEXT, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL);

CREATE TABLE calibration_decisions (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  item_id TEXT, state_json TEXT NOT NULL, rec_json TEXT NOT NULL, envelope_json TEXT NOT NULL, rng_json TEXT NOT NULL,
  agent_json TEXT, branch TEXT, final_json TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('random','agent','engine')),
  surprise TEXT, reason TEXT, fallback_reason TEXT, violations_json TEXT, model TEXT, prompt_version TEXT, latency_ms INTEGER,
  created_at TEXT NOT NULL, PRIMARY KEY (session_id, seq));
CREATE TABLE agent_runs (id TEXT PRIMARY KEY, role TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT, input_hash TEXT,
  session_id TEXT, build_id TEXT, thread_id TEXT, tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER,
  outcome TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE grade_runs (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES session_items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('primary','second','human')), criteria_json TEXT, score REAL, confidence REAL,
  agent_run_id TEXT, created_at TEXT NOT NULL);
CREATE TABLE review_tasks (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item_id TEXT, kind TEXT NOT NULL, detail_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', resolved_by TEXT,
  resolved_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE agent_threads (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  persona TEXT NOT NULL CHECK (persona IN ('copilot','test_builder','question_author')), title TEXT NOT NULL DEFAULT '',
  test_id TEXT, created_at TEXT NOT NULL, last_active_at TEXT NOT NULL);
```

**Backfill.** Existing `session_items` with a `question_id` become exposures (`INSERT OR IGNORE`, because older data may hold repeats for one person). Existing questions are given `scope_check='pending'` and are re-checked by the Steward. Until they pass, they remain eligible only when the topic has no scope items. This keeps today's data and tests working.

**New permissions** (to be added to the catalog by the accounts owner): `questions.review`, `cohorts.manage`, `teams.manage`, `agents.use`.

## 16. API and route changes

These are added under `src/routes` after the accounts and React work lands. Existing routes keep working.

| Route | Purpose |
|---|---|
| `GET/POST /api/admin/scope-terms`, `GET/PUT /api/admin/topics/:id/scope`, `GET/PUT /api/admin/tests/:id/scope`, `GET /api/admin/tests/:id/scope/effective` | Scope model |
| `GET/POST/PATCH /api/admin/cohorts`, `/api/admin/teams` | Groups. `POST /tests/:id/invitations` accepts `cohortId` and `teamId` |
| `POST/GET /api/admin/bank/builds`, `GET /bank/builds/:id`, `POST /bank/builds/:id/cancel` | Bank builds |
| `GET /api/admin/bank/drafts`, `POST /api/admin/questions/bulk` (approve, reject, retire, relabel) | Review |
| `GET /api/admin/bank/coverage`, `GET /api/admin/questions/:id/exposure` | Matrix and stats |
| `GET /api/admin/bank/proposals`, `POST /bank/proposals/bulk`, `POST /bank/steward/run` | Maintainer |
| `GET /api/admin/sessions/:id/calibration`, `GET/POST /api/admin/review-tasks` | Evidence and gates |
| `GET/POST /api/admin/agent-threads`, `/api/agents/staff/:threadId` (AG-UI) | Staff agents |
| `POST /api/admin/questions/generate` | Kept. It becomes a one-cell build |

The candidate API is unchanged.

## 17. Phased migration

Work starts after the accounts and React work merges.
- **Every phase:** the `mock` path keeps working, every existing test stays green, and new tests are added.
- **The switch:** `AGENT_RUNTIME = off | shadow | on` (env), with a per-test override. `shadow` runs the Calibrator alongside the classic path and logs its decisions without using them. A session's `runtime` is fixed at `start()`.

| Phase | Ships |
|---|---|
| 0 | Migration 0003; `invokeAgent` wrapper and `agent_runs`; new roles; seeded RNG and `sessions.seed` in the classic path; exposure logging and the per-person hard rule; cohorts and teams in the invite flow |
| 1 | Scope model and enforcement (chips UI, vocabulary seed, code check, Scope Judge, grader and report rules, golden set). This fixes the owner's bug first |
| 2 | Multi-level `BankBuildWorkflow` (from the REST UI), drafts with bulk review, coverage matrix (read-only), exposure-aware selection |
| 3 | `SessionAgent`: alarms, prefetch, Calibrator (`shadow`, then `on` per test after the simulation gate passes); criterion Grader; `EvaluationWorkflow` on `AgentWorkflow` with second opinion and gates |
| 4 | `StaffAgent` with AG-UI: Question Author conversation, Test Builder, Copilot |
| 5 | Bank Steward statistics and proposals (once there are enough responses) |
| 6 | Voice (later) |

## 18. Open questions

1. When the bank is short for one person in a `bank_only` test, should the per-person rule be relaxed (for example, a retake after 12 months)? The default is no.
2. Should hiring tests allow live authoring at all, or only pre-built banks? The recommended default is off for hiring.
3. Should embeddings (Vectorize) supplement MinHash for near-duplicate detection, and with which model?
4. Should the Calibrator's reason be visible to the test taker in full reports? The recommendation is evaluator-only.
5. Who curates the scope vocabulary, and should there be a shared seed list per ecosystem?
6. Should test-level scope be allowed to widen a topic scope with a warning, rather than requiring a topic edit?
7. Minimum package age policy: the 14-day rule is met by `ai` and `@ag-ui/client`, but not yet by `agents` 0.34.1 or `@ag-ui/cloudflare-agents` 0.2.0.
