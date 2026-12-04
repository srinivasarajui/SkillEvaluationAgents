# Ardhamaindha? by Vasista — Requirements (v0.3)

> v0.3 makes the backend **agentic** (Cloudflare Agents SDK and Workflows) and adds:
> - adaptive difficulty chosen by a Calibrator agent within code guardrails;
> - question exposure control;
> - a richer **scope** model with strict scope discipline;
> - a redesigned, multi-level question bank generator and a Bank Steward maintainer;
> - conversational Test Builder and Question Author agents;
> - staff accounts, roles, cohorts and teams.
>
> Decisions confirmed with the product owner are marked ✅. Open items are listed in §11.
> The design is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Changelog

| Version | Date | Changes |
|---|---|---|
| **v0.3** | 2026-12-04 | **New FRs:**<ul><li>FR-37–41: accounts, roles, cohorts, teams</li><li>FR-42–48: scope model and scope discipline</li><li>FR-49–52: question bank generation</li><li>FR-53–55: Bank Steward</li><li>FR-56–58: exposure control</li><li>FR-59–63: Calibrator</li><li>FR-64–68: staff agents, review gates, rollout</li></ul>**Changed FRs:** FR-2, 5, 6, 9, 11, 12, 13, 17, 18, 19, 21, 25, 26, 30, 31, 32, 34, 35.<br>**Other sections:** §5 rewritten for the Calibrator and exposure control; §2, §6, §7, §8, §9, §10 and §11 updated |
| v0.2 | 2026-11 | Adaptive, agent-conducted evaluation; replaces the v0.1 fixed test |

Changed requirements are marked *(changed in v0.3)*. FR numbers are stable: existing numbers keep their meaning, and new requirements get new numbers.

## 1. Purpose

A web tool where **AI agents conduct a technical evaluation** of a person on technologies, topics and sub-topics that **we choose**. The test **adapts** to the person: it gets harder when they do well and easier when they struggle, so it finds their real level quickly. It checks not only *what* they know, but whether they understand **design and best practices and why they are used**.

The test **only assumes knowledge inside the stated scope** ✅. For example, "React state management" tests useState, useReducer, lifting state up and Context, not Zustand or Redux, unless those are named.

The result is a **score from 0 to 10** (overall and per topic) plus a **detailed assessment report** that explains what was tested, what the person showed, and where the gaps are.

## 2. Users and use cases ✅

| Role | Description |
|---|---|
| **Staff** | Hiring managers, tech leads, L&D owners and admins. They have accounts (username and password, or Google/Microsoft SSO), are invite-only, and act through permission-based roles (a built-in **Admin** role has every permission). Depending on their permissions, they define topics and scopes, curate the question bank, build tests, invite people, read reports and override grades. |
| **Test taker** | An internal **employee** (skill mapping or upskilling), who gets a participant account by default and sees "My tests". Or an external **candidate** (hiring), who opens a private invitation link; that link can be converted to an account. |
| **AI agents** | Conductor (code), Calibrator, Grader, Interviewer, Question Author, Scope Judge, Report Writer, Test Builder, Bank Steward and StaffCopilot (§6). |

Each test has a **purpose** (`hiring` or `internal`) and a **report visibility** setting:
- `evaluator`: only staff see results;
- `candidate_summary`: the taker sees scores and a summary;
- `candidate_full`: the taker sees the full report.

Hiring tests default to `evaluator`; internal tests default to `candidate_full`.

## 3. Glossary

- **Topic**: a technology or area, e.g. "React", "PostgreSQL", "System Design".
- **Sub-topic**: a narrower area inside a topic, e.g. React → "Hooks", "State management".
- **Scope item**: a named technology, framework, library or concept (with an optional version) that a topic, sub-topic or test **includes** or **excludes**, e.g. include `React 19`, include concept `lifting state up`, exclude `Redux`.
- **Effective scope**: the scope a session uses. It combines the topic and sub-topic scope items, narrowed by the test, plus the core **built-ins** of each included technology, minus the exclusions.
- **Question bank**: reusable questions tagged with topic, sub-topic, type, difficulty (1–5), focus and the scope terms they use or assess.
- **Focus**: what a question probes: `knowledge`, `application`, `design`, `best_practice`, `debugging`.
- **Test**: a template: chosen topics (with weights), sub-topics, scope narrowing, time limit, allowed question types, follow-up settings, report visibility, exposure and surprise settings.
- **Session**: one person's run through one test.
- **Item**: one question as presented inside a session (a snapshot of a bank question, or a follow-up).
- **Ability (θ)**: the engine's estimate of the person's level per topic on the difficulty scale (0.5–5.5).
- **Cohort**: a named drive or batch chosen at invite time, e.g. "Campus drive Hyderabad 2026".
- **Team**: an employee's department.
- **Season**: the rolling 90-day window used for exposure control.
- **Exposure**: one presentation of a bank question to a person.
- **Engine recommendation**: the deterministic next target (§5.1).
- **Calibrator decision**: the agent's chosen target within the guardrails (§5.2).
- **Surprise**: a deliberate, bounded deviation from the recommendation.
- **Build**: one BankBuildWorkflow run that generates draft questions.
- **Proposal**: a Bank Steward change awaiting approval.
- **Coverage matrix**: active questions per scope × level × type.

## 4. Functional requirements

### 4.1 Topics and sub-topics
- **FR-1** Admin manages a two-level catalog: topics and their sub-topics (name, description). Names are unique within their parent.
- **FR-2** *(changed in v0.3)* A topic or sub-topic used by a test, by bank questions or by scope items cannot be deleted. Topics and sub-topics carry scope items (FR-42).

### 4.2 Question bank (hybrid) ✅
- **FR-3** Question types ✅: `mcq_single`, `mcq_multi`, `text` (explain / design / trade-off), `coding`, `matching`, `ordering`.
- **FR-4** Admin can create, edit and retire bank questions manually.
- **FR-5** *(changed in v0.3)* Admin generates questions through the **Question Author** and **BankBuildWorkflow** (FR-49–52). The single-cell `POST /questions/generate` stays, implemented as a one-cell build. Generated questions are stored with `source = ai`.
- **FR-6** *(changed in v0.3)* Bank questions have a status: `draft` (not used in tests), `active` or `retired`. A retired question also records a reason (`rejected_draft`, `steward`, `manual`, …).
  - Generated questions start as `draft` for review.
  - Questions generated **live during a session** (bank gap, `hybrid`/`ai_only`) must pass the scope check (FR-46). They are stored as `active` + `source = ai_live` and flagged for review.
- **FR-7** Generated questions are validated for structure: an MCQ has exactly one correct option for `mcq_single`; matching pairs are complete; ordering has ≥ 3 items; text and coding questions have a rubric and a reference answer. Invalid output is rejected.
- **FR-8** Answer keys, rubrics and reference answers are **never** sent to the test taker.

### 4.3 Test definition
- **FR-9** *(changed in v0.3)* A test has:
  - title, description and purpose;
  - time limit (minutes) ✅;
  - start difficulty (default 3);
  - maximum number of questions (safety cap, default 40);
  - allowed question types;
  - question source mode (`hybrid` default, `bank_only`, `ai_only`);
  - follow-ups on/off and the maximum follow-ups per question (default 1);
  - report visibility;
  - **new in v0.3:** scope narrowing (FR-43), default cohort, surprise rate (default 0.15, range 0–0.30), exposure window (default 90 days), exposure soft cap (default 3 per question per cohort or team per window), and optionally the expected sessions per 90 days.
- **FR-10** A test targets ≥ 1 topic, each with a weight and an optional subset of its sub-topics (none selected = all).
- **FR-11** *(changed in v0.3)* Lifecycle: `draft` → `published` → `archived`. Only drafts can be edited; only published tests accept invitations. The effective scope is snapshotted at publish.

### 4.4 Invitations
- **FR-12** *(changed in v0.3)* Staff invite a person (name, email, kind `candidate`/`employee`, **cohort** and, for employees, **team**) to a published test.
  - The cohort defaults to the test's default cohort; the team defaults to the person's team.
  - Employees with an account see the test under "My tests". Candidates get a unique link that expires (default 7 days).
  - Only a hash of the token is stored.
- **FR-13** *(changed in v0.3)* Staff can list sessions per test and revoke an unused invitation. Invitation emails are sent when an email provider is configured; otherwise the link is shown to the staff member, who shares it.

### 4.5 Conducting the adaptive test ✅
- **FR-14** The taker sees an intro (test name, topics covered, time limit, rules: one question at a time, no going back, follow-ups may be asked) and starts when ready.
- **FR-15** **Fixed time limit** ✅: the deadline is set when the test starts and enforced on the server (30 s grace). The test ends when time is up, the question cap is reached, the bank and generator are exhausted, or the taker ends early.
- **FR-16** **One question at a time, no going back.** After each answer the engine grades it, updates the ability estimate and picks the next item.
- **FR-17** *(changed in v0.3)* **Adaptive selection** (§5):
  - the first item is random (FR-59);
  - after that, the **Calibrator** agent chooses the topic, sub-topic, type and difficulty within code guardrails (FR-60–62);
  - the engine's deterministic recommendation is the fallback.
- **FR-18** *(changed in v0.3)* **Question source** ✅ (`hybrid`): use an active bank question that:
  - is **in the session's effective scope**;
  - **has not been shown to this person before**;
  - matches the target (nearest difficulty within ±1);
  - is **least exposed** to the session's cohort and team in the current season (FR-56–58).

  Otherwise the *Question Author* writes one on the spot. It must pass the scope check before it is shown, and it is added to the bank.
- **FR-19** *(changed in v0.3)* **Interview-style follow-ups** ✅: after a `text` or `coding` answer, the *Interviewer* may propose a follow-up that probes reasoning ("Why did you choose X over Y?", "What breaks if…?").
  - It is asked only if all of these hold: follow-ups are enabled, the per-question limit isn't reached, at least 2 minutes remain, it does not reveal the answer, and it **passes the scope check** (FR-46).
  - Follow-ups are graded like text items, at half weight.
- **FR-20** **Coding** ✅: candidates write code in a browser editor. v1 grades it by **AI review** (correctness, edge cases, complexity, design, readability); the design allows adding sandboxed test execution later (§10).
- **FR-21** *(changed in v0.3)* MCQ options, matching right-hand items and ordering items are **shuffled per session**, using the session's seeded RNG. The item snapshot stores the shuffled order and the matching answer key.
- **FR-22** If AI grading fails during the test, the taker is not blocked: the item is stored as answered/ungraded, the engine continues with what it knows, and the item is graded after the session (§4.6).
- **FR-23** Integrity signals (tab blur, paste, copy, fullscreen exit) are recorded and shown to evaluators. They never change scores automatically.

### 4.6 Evaluation and scoring ✅
- **FR-24** Auto-grading:
  - `mcq_single`: 0/1;
  - `mcq_multi`: partial, (correct picks − wrong picks) / correct count, min 0;
  - `matching`: the fraction of correct pairs;
  - `ordering`: the fraction of item pairs in the correct relative order.
- **FR-25** *(changed in v0.3)* AI grading of `text`, `coding` and follow-ups is done against the rubric and reference answer.
  - The Grader returns a verdict for each rubric criterion, quoting the answer as evidence. **Code** checks the quotes and computes the 0–1 score.
  - The result also includes feedback and a confidence.
  - Answers are treated as untrusted data (prompt-injection guard).
  - The Grader **never penalises an answer for not mentioning a technology outside the scope** (FR-48).
- **FR-26** *(changed in v0.3: wording only)* **Topic score 0–10** ✅ = the final ability estimate θ (partial-credit Rasch model, §5.3) mapped linearly from 0.5–5.5 to 0–10, one decimal. Also stored: number of items and standard error (shown as "± x"). Scores are computed only by code, from the stored item grades.
- **FR-27** **Overall score 0–10** = weighted mean of topic scores (topics with no items are reported as "not assessed" and excluded).
- **FR-28** Level labels: 0–1.9 *Novice*, 2–3.9 *Beginner*, 4–5.9 *Intermediate*, 6–7.9 *Advanced*, 8–10 *Expert*.
- **FR-29** Sub-topic results are not scored separately ✅; they appear in the report as observations.
- **FR-30** *(changed in v0.3)* After the session ends, a durable **EvaluationWorkflow** runs. Its steps:
  1. grade any ungraded items;
  2. get **second opinions** where they are triggered (low confidence, failed evidence check, injection flag, or hiring tests if configured);
  3. **reconcile** in code (FR-66);
  4. compute scores in code;
  5. have the *Report Writer* produce the report, then verify it in code (numbers and scope);
  6. wait at a **human gate** when review tasks are open or the report needs releasing;
  7. mark the session `evaluated`.

  Each step is retried. On failure the session is `failed`, and staff can re-run it.
- **FR-31** *(changed in v0.3)* Staff with `sessions.review` can **override** any item's score. A human grade always wins. Topic and overall scores are recomputed. The narrative can be regenerated on demand.

### 4.7 The assessment report
- **FR-32** *(changed in v0.3)* The report contains:
  1. **Test scope**: what was tested, computed rather than AI-written:
     - topics and sub-topics;
     - the **scope items** (included technologies, frameworks, libraries and concepts, plus the exclusions);
     - question types;
     - the difficulty range reached.
  2. **Scores**: overall and per-topic 0–10, level, ± error, number of questions.
  3. **Summary**: 3–6 sentences on the overall skill profile.
  4. **Per-topic assessment**: strengths, gaps, sub-topic observations, and specifically the person's understanding of **design and best practices** (the "why").
  5. **Recommendation**: for hiring, `strong_yes` / `yes` / `lean_no` / `no` (advisory); for internal tests, a **learning plan** (prioritised next steps).
  6. **Evidence** (evaluator view), for every item:
     - the answer, grade, AI feedback and confidence (and second opinions);
     - follow-ups and integrity events;
     - the **calibration decision**: the engine's suggestion, the agent's choice, whether it was a surprise, and the reason.

  The narrative and learning plan may only name in-scope terms (FR-48).
- **FR-33** The taker sees the report according to the test's visibility setting.

### 4.8 Accounts, roles, cohorts and teams (new in v0.3)
- **FR-37** **Staff accounts** ✅ are invite-only. Staff sign in with username and password, or with Google or Microsoft SSO. Staff can be suspended. `ADMIN_API_KEY` remains a break-glass bearer for automation.
- **FR-38** **Roles** ✅ are named sets of permissions from a fixed catalog. The built-in **Admin** role holds every permission and cannot be edited or deleted. Every admin API route and every agent tool checks permissions. v0.3 adds `questions.review`, `cohorts.manage`, `teams.manage` and `agents.use`.
- **FR-39** **Participants** ✅:
  - employees get participant accounts by default;
  - external candidates get a private link, which can be converted to an account;
  - a person (`people` row) links to at most one account;
  - participants see only their own tests and reports.
- **FR-40** **Cohorts**: staff manage named cohorts (name, kind `drive`/`batch`/`other`, optional dates, description, archived). A cohort is chosen at invite time and stored on the session.
- **FR-41** **Teams**: staff manage teams (departments). An employee belongs to at most one team, and the session stores the team at invite time.

### 4.9 Scope (new in v0.3) ✅
- **FR-42** **Scope items.** Topics, sub-topics and tests carry scope items, each with:
  - a `kind` ∈ {`technology`, `framework`, `library`, `concept`};
  - a name and an optional **version** (e.g. React 19, TypeScript 5);
  - a mode, `include` or `exclude` (e.g. "no class components", "no Redux");
  - an optional note.

  Items come from a shared vocabulary with aliases and with relations to other terms: **built-in** (useState is a built-in of React), **implies** (React implies JavaScript, JSX) and **ecosystem** (Redux is an ecosystem library of React and is *not* implied).
- **FR-43** **Inheritance and narrowing.** A test inherits the scope of its topics and selected sub-topics, and can only narrow it:
  - drop includes;
  - pin versions;
  - add excludes.

  The effective scope is includes + built-ins + implied terms − excludes, and exclusions always win. It is shown live while editing and snapshotted at publish.
- **FR-44** **Scope UX.**
  - Chip inputs grouped by kind, with autocomplete from the vocabulary, a version picker and an include/exclude toggle.
  - Hovering a chip shows its built-ins.
  - The Question Author and Test Builder suggest chips, which the admin accepts individually.
  - A term not in the vocabulary is created as a draft term that needs `topics.manage` to accept.
- **FR-45** **Scope discipline (critical).** Questions, answer keys, distractors, code, follow-ups, rubrics and reports may use **only** the technologies, frameworks, libraries and concepts the effective scope names, plus the core built-in features of a named technology. Nothing outside the scope may be required, mentioned or used as a distractor.
- **FR-46** **Scope check before the bank or the candidate.** Every generated draft, live item and follow-up passes three checks:
  1. the Question Author's self-check (it lists the terms it uses and the concepts it assesses);
  2. a **code named-entity check**: vocabulary and alias matching, plus package names in imports;
  3. a separate **LLM Scope Judge**.

  Any violation rejects the item, and the reason is recorded. An admin may override a rejection for a draft, with a written reason.
- **FR-47** **In-scope selection.** A session only serves questions whose terms are all inside its effective scope. The Calibrator only targets cells that have in-scope supply.
- **FR-48** **Grading and reports respect scope.** Graders never penalise an answer for not mentioning a tool the scope does not name. Report text is checked in code for out-of-scope terms and regenerated (or replaced by a template) if any are found.

### 4.10 Question bank generation (new in v0.3) ✅
- **FR-49** **Build requests.**
  - **Scope of a build:** a whole test (all its topics, sub-topics and allowed types), a topic or sub-topic, or a question type.
  - **Size:** a target count, at most 200 per build.
  - **Multi-level difficulty spread:** one build produces several levels at once. The spread can be:
    - a range ("1–5");
    - explicit counts ("2×L2, 3×L3, 2×L4");
    - balanced around the test's start level;
    - "fill coverage gaps".
  - Counts are spread across topics (by weight), sub-topics, types and levels.
- **FR-50** **Question Author conversation.** Before generating, the Question Author asks the admin a few clarifying questions:
  - audience;
  - seniority;
  - focus areas;
  - what good looks like;
  - things to avoid (which become exclusions);
  - examples.

  It then proposes an editable build plan (scope × type × level counts, estimated cost). The build starts only when the admin approves the plan.
- **FR-51** **BankBuildWorkflow.** It is durable and shows progress. For each batch it runs:
  - generation;
  - structural validation (FR-7);
  - the scope check (FR-46);
  - near-duplicate detection against the bank and the run;
  - **blind-solve**: an independent solver must reach the key;
  - an independent **difficulty estimate**: a mismatch of 2 or more levels is flagged.

  Builds can be cancelled; questions already drafted are kept.
- **FR-52** **Drafts and bulk review.**
  - Drafts land in a review view, filterable by build and signal (scope, blind-solve, estimated level, nearest duplicate).
  - Staff with `questions.review` can bulk approve (including "approve all passing"), reject, edit, or accept the suggested level.
  - Editing a draft re-runs the code checks.

### 4.11 Bank maintenance (new in v0.3) ✅
- **FR-53** **Coverage matrix.** For a test or topic, the bank shows a matrix of scope (topic → sub-topic → optional concept) × level 1–5 × type. Each cell shows:
  - active and draft counts against its target;
  - 90-day exposure;
  - quality signals: flags, observed-versus-labelled difficulty, scope failures;
  - open proposals.

  The admin can start a fill directly from a cell.
- **FR-54** **Bank Steward.** It runs nightly and on demand, and proposes:
  - filling coverage gaps;
  - **relabelling** questions whose observed difficulty differs from their label;
  - retiring over-exposed, low-discrimination or flagged questions;
  - merging near-duplicates;
  - retiring or re-tagging out-of-scope questions after a scope change;
  - refreshing stale questions (as replacement drafts);
  - reviewing disputed keys.

  Every proposal shows its evidence. Nothing changes until staff approve; bulk approval is supported and every applied change is audited.
- **FR-55** **Question statistics.** The bank shows, per question:
  - responses (n), facility, observed difficulty ± error and discrimination;
  - exposures (all time and in the current season), distinct cohorts and the last exposure.

### 4.12 Exposure control (new in v0.3) ✅
- **FR-56** **No repeats for a person.** The same person never sees the same bank question twice, across all their sessions.
- **FR-57** **Soft group limits.**
  - Within the session's cohort and team, and within a rolling **90-day** season, selection prefers the questions least exposed to that group, and avoids questions over the soft cap.
  - A test is **never stalled** by these limits. If the bank runs short, selection widens the target. Failing that, `hybrid`/`ai_only` tests have the Question Author write a fresh in-scope item, and `bank_only` tests reuse the least-exposed question the person has not seen. Only after all that is the topic treated as exhausted.
- **FR-58** **Exposure tracking.** Every presentation records the question, person, cohort, team, session and time.

### 4.13 Calibrator (new in v0.3) ✅
- **FR-59** **Random first item.** The first item has a random topic (weighted), sub-topic and type, and a difficulty drawn around the test's start level (start ± 1). It differs between sessions and is reproducible from the session seed.
- **FR-60** **Calibrator decides within guardrails.** After each answer, the Calibrator agent reads:
  - the measured ability (θ, SE) per topic;
  - recent correctness;
  - the plan and coverage;
  - the engine's recommendation;
  - the guardrail envelope.

  It then chooses the next target and whether to go harder or easier, with a reason. Steps are bounded:
  - at most ±2 levels from the previous difficulty in that topic, within 1–5;
  - within ±1 of the recommendation unless it is a surprise;
  - topic, sub-topic and type balance kept within one item of the plan.
- **FR-61** **Deliberate surprises.** Occasionally the Calibrator makes a bounded surprise: an easier or harder item (±1–2 from the recommendation), or a topic or type switch. This keeps the pattern from being guessed.
  - Surprises are only possible when a seeded surprise token is granted, at the test's surprise rate.
  - Two surprises never come in a row.
  - Surprises are capped at 20% of items.
- **FR-62** **Validation, fallback and logging.** Code validates every decision.
  - An invalid decision, an LLM error or a timeout falls back to the engine's recommendation.
  - Every choice is logged: inputs, the engine's recommendation, the guardrails, the agent's choice, the final target, whether it was a surprise, the reason, and any fallback reason.
  - The Calibrator never sees answer text, identity, cohort or team.
- **FR-63** **Fair and reproducible scoring.** The engine is the only source of θ and of the 0–10 scores. Scores can be reproduced from the logged items alone. In `mock` mode the whole session path is deterministic for a given seed and given answers.

### 4.14 Staff agents (new in v0.3) ✅
- **FR-64** **Test Builder.** A conversational agent that collects, asking only for what is missing:
  - role and purpose;
  - seniority (which sets the start difficulty);
  - topics, weights and scope;
  - duration;
  - question types;
  - follow-ups;
  - report visibility;
  - cohort;
  - source mode.

  It creates a **draft** test and can offer to start a bank build (which needs approval). A person reviews and publishes the test; no agent publishes.
- **FR-65** **StaffCopilot and approvals.**
  - The conversational staff agents (Test Builder, Question Author, Copilot) stream over **AG-UI**.
  - They run with the signed-in user's permissions.
  - They may read and create drafts on their own. Every other change (activation, builds, overrides, catalog changes, proposals) appears as an **approval card** that the user must accept.
- **FR-66** **Review gates.** Grades come in a fixed order of precedence: human, then reconciled, then primary AI, then auto.
  - If two AI grades differ by more than 0.2, a review task is opened. Within 0.2, they are averaged.
  - Hiring reports can be held until a reviewer resolves the open tasks and releases the report.
- **FR-67** **Agent runtime rollout.** A flag `AGENT_RUNTIME` (`off` | `shadow` | `on`), with a per-test override, chooses between the classic path and the agent runtime. `shadow` runs the Calibrator and logs its decisions without using them. A session keeps the runtime it started with.
- **FR-68** **Agent run log.** Every LLM call records its role, model, prompt version, tokens, latency and outcome, with no personal data. Staff can see cost per session and per build.

## 5. Adaptive engine *(changed in v0.3)*

The engine is deterministic code. It computes the recommendation, the guardrails and θ. The Calibrator agent chooses within the guardrails. Exposure control and the scope filter then pick the concrete question.

### 5.1 Engine recommendation (the v0.2 selection, unchanged)
1. **Topic:** the topic with the lowest `(items asked + 1) / weight`.
2. **Sub-topic:** the allowed sub-topic of that topic with the fewest items (seeded random tie-break).
3. **Difficulty:** the start difficulty for a topic's first item; afterwards `round(θ + 0.3)`, clamped to 1–5 (slightly above the estimate, to find the ceiling).
4. **Type:** the allowed type with the lowest `uses / type weight` (weights: mcq_single 3, text 3, mcq_multi 2, coding 1.5, matching 1, ordering 1). Coding is skipped if fewer than 8 minutes remain.

The **first item** of a session is random instead (FR-59):
- weighted topic;
- uniform sub-topic;
- weighted type;
- difficulty = start + δ, with δ ∈ {−1, 0, +1} at probabilities {0.25, 0.5, 0.25}, clamped.

### 5.2 Calibrator and guardrails
- **When it runs:** while the person answers item *n*, the Calibrator prepares two branches, for "success" (score ≥ 0.5) and "struggle" (below 0.5). This keeps auto-graded steps under 1 s.
- **Branch choice:** code picks the branch from the actual score and validates it against the guardrails, computed from the true state:
  - **G1 – topic:** in the plan and not exhausted; at most one item ahead of its weighted share; unassessed topics are forced when slots run short.
  - **G2 – sub-topic:** allowed, and at most one more than the topic's least-covered sub-topic.
  - **G3 – type:** allowed; coding needs at least 8 minutes; at most one more than its rotation target.
  - **G4 – difficulty step:** an integer from 1 to 5, within ±2 of the previous difficulty in that topic.
  - **G5 – distance from the recommendation:** within ±1 without a surprise; −2 to −1 for an `easier` surprise; +1 to +2 for a `harder` surprise.
  - **G6 – surprise budget:** a seeded token is granted with probability `surprise_rate` after the second item; no surprise directly after a surprise; at most 20% of items.
  - **G7 – supply:** in-scope questions the person has not seen exist at d ± 1, or the source mode allows authoring.
- **Fallback:** a branch that fails any guardrail, is late (more than 300 ms after an auto-grade, or more than 500 ms after an AI grade), or errors is replaced by the engine recommendation. The reason is logged.
- **Mock mode:** the mock Calibrator returns the recommendation, plus a seeded surprise when a token is granted.

### 5.3 Ability estimate (unchanged)
- **Model:** partial-credit Rasch, `P(correct | θ, d) = 1 / (1 + e^(−1.5(θ − d)))`.
- **Estimate:** θ per topic is the maximum a-posteriori estimate over a grid 0.5–5.5 (step 0.01), with a normal prior centred on the start difficulty (σ = 1.25).
- **Likelihood:** each item with score s ∈ [0, 1] adds `w·[s·ln P + (1 − s)·ln(1 − P)]` (w = 1, follow-ups 0.5).
- **Standard error:** `1 / sqrt(Σ w·1.5²·P(1 − P) + 1/σ²)`.
- **Stateless:** the estimate is recomputed from the stored items on every step. Surprise items are scored by the same rule; they change only how much information an item adds.

### 5.4 Exposure control and question pick
1. **Candidates:** active questions that are in scope, unseen by the person, in the target topic, with |d − target| ≤ 1.
2. **Pick:** the lowest-cost candidate:

   ```
   cost = 2·|Δd| + 0.5·[type≠] + 0.5·[subtopic≠] + E_cohort + E_team + 0.1·E_all
        + 3·[over soft cap] + 0.3·seeded jitter
   ```

   E counts exposures in the 90-day window.
3. **Fallback order:** widen to d ± 2 and sibling sub-topics; then author a fresh item (`hybrid`/`ai_only`); then the least-exposed unseen item over the cap (`bank_only`); then mark the topic exhausted.

## 6. AI agents and the model adapter ✅ *(changed in v0.3)*

| Agent | Job | Autonomy |
|---|---|---|
| **Conductor** (code, SessionAgent Durable Object) | Runs the session: timing, follow-up budget, ending | Deterministic |
| **Calibrator** | Chooses the next target and surprises (§5.2) | Validated by code; engine fallback |
| **Grader** + **Interviewer** | Criterion verdicts with evidence; one follow-up | Code computes the score; follow-ups are scope-checked |
| **Second-opinion Grader** | Independent re-grade | Never changes a score alone |
| **Question Author** | Clarifies, then drafts in bulk or live | Drafts need approval; live items are flagged |
| **Scope Judge** | Rejects out-of-scope drafts and follow-ups | Gate; admin override with a reason |
| **Blind Solver / Difficulty Estimator** | Signals for review | Advisory |
| **Report Writer** | Narrative and learning plan | Prose only; verified by code |
| **Test Builder** | Builds draft tests | Drafts alone; publishing is human |
| **Bank Steward** | Statistics, coverage, proposals | Proposals only |
| **StaffCopilot** | Questions about results and the bank | Reads alone; mutations need approval |

- **FR-34** *(changed in v0.3)* **Model adapter.** All structured agent calls go through one LLM interface (`runAgent`). Providers:
  - `workers-ai`: the **default**. Cloudflare Workers AI (`@cf/openai/gpt-oss-120b`), optionally routed through AI Gateway for logs, caching and rate limits.
  - `anthropic`: Claude through **AI Gateway** (bring your own key, a key stored in the gateway, or Unified Billing).
  - `gateway-compat`: any other provider through AI Gateway's OpenAI-compatible endpoint.
  - `mock`: deterministic output for local development and tests.

  Conversational staff agents use the AI SDK, with model objects built from the same `provider:model` settings (and a mock model offline).
- **FR-35** *(changed in v0.3)* The model is configured **per agent role** as `provider:model`: `LLM_DEFAULT`, `LLM_GENERATOR` (Question Author), `LLM_GRADER`, `LLM_REPORTER`, plus the new `LLM_CALIBRATOR`, `LLM_INTERVIEWER`, `LLM_SCOPE_JUDGE`, `LLM_SOLVER`, `LLM_ESTIMATOR`, `LLM_GRADER_SECOND`, `LLM_STEWARD` and `LLM_STAFF`. Unset roles fall back to `LLM_DEFAULT`.
- **FR-36** Every agent output is validated against a schema; one corrective retry, then a typed error.

## 7. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | *(changed)* **Cloudflare-only runtime**: Workers (API and the React SPA as static assets), D1, Durable Objects (Agents SDK), Workers AI, AI Gateway, Workflows, Cron Triggers. |
| NFR-2 | *(changed)* **Security**: staff use Better Auth sessions plus permission checks; `ADMIN_API_KEY` is break-glass only. Session endpoints are scoped by an unguessable token (only its SHA-256 is stored), and a SessionAgent is addressed by session id, never by token. Zod validation on all input; parameterised SQL only. Answer keys never leave the server, and a contract test checks every outbound candidate frame. |
| NFR-3 | **Privacy**: test-taker identity (name, email) is never sent to an LLM. The Calibrator also never receives cohort, team or answer text. With `workers-ai`, data stays on Cloudflare. |
| NFR-4 | *(changed)* **Responsiveness**: an auto-graded answer returns the next question in under 1 s (the Calibrator decision is prepared ahead). AI-graded or generated steps target under 15 s, with a visible "evaluating" state. Calibrator waits are capped at 300 ms (auto-graded) and 500 ms (after an AI grade). |
| NFR-5 | **Reliability**: post-session evaluation and bank builds are durable (Workflows step retries). Expired sessions are closed by a deadline alarm, with a cron sweep as backstop. |
| NFR-6 | **Concurrency safety**: at most one open item per session (database constraint, plus the SessionAgent serialises commands), so double submits can't skip or duplicate questions. |
| NFR-7 | **Testability**: automated tests run in the Workers runtime (Vitest + Miniflare) with the `mock` provider. They include seeded determinism, key-leak contract tests and the scope golden set. |
| NFR-8 | *(changed)* **Fairness**: identical guardrails and surprise rates for every taker; scores come from code only; every decision is logged; exposure control limits question sharing within cohorts and teams; out-of-scope knowledge is never assumed. Hiring tests should use `hybrid` or `bank_only`. |
| NFR-9 | *(new)* **Evals**: model or prompt changes for any role must pass the golden sets: scope (100% of out-of-scope cases rejected), Calibrator simulation (θ RMSE ≤ 1.1× engine-only, fallback < 10%), grader agreement (MAE ≤ 0.12, QWK ≥ 0.75), blind-solve pass ≥ 90%. |
| NFR-10 | *(new)* **Dependencies**: agent framework packages are pinned to exact versions (`agents` 0.34.1 at the time of writing). Upgrades are gated on the eval suite. |

## 8. Architecture *(changed in v0.3)*

See [ARCHITECTURE.md](ARCHITECTURE.md).
- **Candidate requests:** they reach a per-session `SessionAgent` Durable Object (Conductor plus Calibrator, Grader and Interviewer panel).
- **Staff:** they talk to a per-thread `StaffAgent` over AG-UI.
- **Long jobs** run as Workflows: `EvaluationWorkflow`, `BankBuildWorkflow` and `BankMaintenanceWorkflow`.
- **D1** stays the system of record.

Session state machine: `invited → in_progress → completed → evaluating → evaluated`, side exits `revoked`, `expired`, `failed` (re-runnable). `evaluating` may wait at a human gate.

## 9. API overview *(changed in v0.3)*

Staff (Better Auth session cookie with permission checks, or the break-glass bearer), prefix `/api/admin`:
- **Catalog and content:**
  - `topics` (CRUD, sub-topics via `parent_id`), plus `topics/:id/scope`;
  - `scope-terms`;
  - `questions` (bank CRUD, `POST /questions/generate`, `POST /questions/bulk`, `/questions/:id/exposure`).
- **Bank:**
  - `bank/builds` (start, list, cancel), `bank/drafts`;
  - `bank/coverage`;
  - `bank/proposals` (list, bulk decide), `bank/steward/run`.
- **Tests:** `tests` (CRUD, `/scope`, `/scope/effective`, `/publish`, `/archive`, `/invitations` with `cohortId`/`teamId`, `/sessions`).
- **Groups:** `cohorts`, `teams`.
- **Sessions:** `sessions/:id` (full result), `/calibration`, `/revoke`, `/reevaluate`; `items/:id` (override); `review-tasks`.
- **Users and settings:** `users`, `roles`, `config/llm`.
- **Agents:** `agent-threads`. AG-UI endpoint: `/api/agents/staff/:threadId`.

Test taker, prefix `/api/session/:token` (unchanged):
`GET /` (intro/status) · `POST /start` · `GET /current` (current item, time left) · `POST /answer` (answer current item → next item) · `POST /finish` (end early) · `POST /events` (integrity) · `GET /report` (if visibility allows).

## 10. Roadmap *(changed in v0.3)*

The phases start after the accounts and React work lands. The mock path and all existing tests stay green throughout.

| Phase | Scope |
|---|---|
| 0 | Data model (scope, cohorts, teams, exposures, decisions, agent runs); agent-call wrapper; seeded RNG; per-person no-repeat rule; cohort/team in the invite flow |
| 1 | **Scope model and enforcement** (FR-42–48), which fixes the reported out-of-scope bug |
| 2 | Multi-level BankBuildWorkflow, draft review, coverage matrix, exposure-aware selection (FR-49, 51–53, 56–58) |
| 3 | SessionAgent with the Calibrator (shadow, then on per test after the simulation gate), criterion grading, second opinions, review gates (FR-59–63, 66, 67) |
| 4 | AG-UI staff agents: Question Author conversation, Test Builder, Copilot (FR-50, 64, 65) |
| 5 | Bank Steward statistics and proposals (FR-54, 55), once there is enough response data |
| 6 | Voice: read-aloud and dictation first, then a live spoken interviewer |
| Later | Sandboxed execution of candidate code (Cloudflare Containers / Sandbox SDK); grading calibration against human samples per model; multi-tenant organisations; embeddings for near-duplicate detection |

## 11. Open questions
1. Should the taker see their score immediately after finishing (internal tests), or only after an evaluator reviews it?
2. Is a minimum number of questions per topic needed for the score to count (e.g. ≥ 3)? v1 reports the standard error instead.
3. Retention period for answers, reports, decision logs and agent conversation history (proposed: agent threads 180 days after last activity).
4. In `bank_only` tests, may the per-person no-repeat rule ever be relaxed (e.g. a retake after 12 months)? Default: no.
5. Should hiring tests allow live question authoring, or only reviewed bank questions? Recommended: off for hiring.
6. Should the Calibrator's reason be visible to test takers in full reports? Recommended: evaluator-only.
7. Who curates the scope vocabulary, and should Vasista ship a seed list per ecosystem?
8. May a test widen a topic's scope (with a warning) instead of requiring a topic edit?
9. Should second opinions run on every hiring test, and on which model family?
10. Minimum package age before adoption (e.g. 14 days), and how it applies to fast-moving `agents` and AG-UI releases.
