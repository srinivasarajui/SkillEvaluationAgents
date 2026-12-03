# Skill Evaluation Agents — Requirements (Draft v0.1)

## 1. Purpose

Hiring teams and engineering managers need a fast, consistent way to measure a
person's **technical skills** (e.g. TypeScript, SQL, system design, Python).
Writing good assessments by hand is slow, and grading open-ended or code answers
is inconsistent between reviewers.

**Skill Evaluation Agents** is a web platform where AI agents help **build**
assessments, and **grade** them, while humans stay in control of what is asked
and of the final hiring decision. It runs entirely on Cloudflare.

## 2. Users and roles

| Role | Description |
|------|-------------|
| **Admin / Evaluator** | Recruiter, hiring manager or tech lead. Manages skills, builds assessments, invites candidates, reviews results, overrides AI grades. |
| **Candidate** | Person being evaluated. Has no account: opens a private invitation link, takes the timed assessment, submits. |
| **AI agents** (system) | Question Generator, Answer Evaluator and Report Writer agents that run on Workers AI. |

## 3. Glossary

- **Skill** – a named, measurable competency (e.g. "SQL", category "Databases").
- **Assessment** – a reusable test template targeting one or more skills, with a time limit and pass mark.
- **Question** – an item in an assessment: `mcq`, `short_answer` or `coding`. Each belongs to one skill and has a difficulty (1–5) and point value.
- **Invitation / Attempt** – one candidate's single run through one assessment, identified by a secret token.
- **Proficiency level** – `beginner`, `developing`, `proficient`, `advanced`, `expert`, derived from the skill score.

## 4. Functional requirements

### 4.1 Skill catalog
- **FR-1** Admin can create, list, update and delete skills (name, category, description). Names are unique.
- **FR-2** A skill that is used by an assessment cannot be deleted.

### 4.2 Assessment authoring
- **FR-3** Admin can create an assessment with title, description, target role, duration (minutes), pass score (0–100) and a list of target skills, each with a weight and a target difficulty.
- **FR-4** Assessments have a lifecycle: `draft` → `published` → `archived`. Only `draft` assessments can have questions changed. Only `published` assessments can receive invitations.
- **FR-5** Admin can add, edit and delete questions manually.
- **FR-6** **AI question generation**: admin asks the *Question Generator agent* to create N questions of a given type and difficulty for a skill. Generated questions are saved to the draft with `source = ai` for human review before publishing.
- **FR-7** Generated questions must be structurally valid (MCQ has 2–6 options and exactly one correct answer; open questions have a grading rubric and reference answer). Invalid AI output is rejected, not stored.
- **FR-8** An assessment cannot be published without at least one question, and every target skill must have at least one question.

### 4.3 Candidate invitation
- **FR-9** Admin invites a candidate (name, email) to a published assessment. The system returns a unique, unguessable invitation link that expires after a configurable number of days (default 7).
- **FR-10** Only a hash of the invitation token is stored.
- **FR-11** Admin can list attempts per assessment with status and score, and revoke an unstarted invitation.
- *(Out of scope for v1: sending the email. The admin copies the link. See §8.)*

### 4.4 Taking an assessment
- **FR-12** Candidate opens the link, sees the assessment intro (title, duration, number of questions, rules) and starts when ready.
- **FR-13** Starting fixes a deadline = start time + duration. The timer is enforced server-side; a small grace period (30 s) covers network latency.
- **FR-14** Candidate sees questions **without** correct answers, rubrics or reference answers.
- **FR-15** Answers are saved one at a time (autosave) and can be changed until submission or deadline.
- **FR-16** Candidate submits explicitly; if the deadline passes, the attempt is auto-submitted on the next request and late answers are rejected.
- **FR-17** Integrity signals: the client reports events such as tab/window blur and paste. They are stored and shown to the admin; they never change the score automatically.
- **FR-18** An attempt can be started once; a submitted attempt cannot be reopened.

### 4.5 Evaluation (agents)
- **FR-19** On submission an **evaluation pipeline** runs durably (Cloudflare Workflows) with per-step retries:
  1. Grade MCQs deterministically.
  2. Grade each `short_answer` / `coding` answer with the *Answer Evaluator agent* against the question's rubric and reference answer, returning a score (0–1), feedback and confidence.
  3. Compute per-skill scores and proficiency levels, and the weighted overall score.
  4. Ask the *Report Writer agent* for a summary, strengths, gaps and a recommendation.
- **FR-20** Empty answers score 0 without calling the AI.
- **FR-21** Candidate answers are treated as untrusted data: prompts instruct the evaluator to ignore any instructions inside the answer.
- **FR-22** If an AI step keeps failing, the attempt is marked `failed` and the admin can re-run evaluation.
- **FR-23** Admin can **override** any answer's score and feedback; the attempt's skill scores and overall score are recomputed. Overrides are marked `evaluated_by = human`.

### 4.6 Scoring rules
- **FR-24** Skill score = Σ(answer score × question points) / Σ(question points) for that skill, as a percentage.
- **FR-25** Overall score = weighted mean of skill scores using the assessment's skill weights.
- **FR-26** Level bands: `<40` beginner, `40–59` developing, `60–74` proficient, `75–89` advanced, `≥90` expert.
- **FR-27** `passed = overall ≥ pass_score`. The AI recommendation (`strong_yes`, `yes`, `lean_no`, `no`) is advisory only.

### 4.7 Results and reporting
- **FR-28** Admin sees, per attempt: overall score, pass/fail, per-skill score and level, each answer with AI feedback and confidence, integrity events, and the AI report.
- **FR-29** Candidate sees a confirmation after submission, not their score (configurable later).

## 5. Non-functional requirements

| ID | Requirement |
|----|-------------|
| NFR-1 | **Platform**: Cloudflare only — Workers (API + static UI), D1 (data), Workers AI (LLM), Workflows (durable evaluation). |
| NFR-2 | **Security**: admin API needs a bearer key (`ADMIN_API_KEY` secret); production should also sit behind Cloudflare Access. Candidate endpoints are scoped to a single attempt by token. All input validated (zod). Parameterised SQL only. |
| NFR-3 | **Privacy**: candidate data limited to name + email; no answer data is sent anywhere except Workers AI. |
| NFR-4 | **Reliability**: evaluation survives Worker restarts and retries transient AI failures (Workflows step retries). |
| NFR-5 | **Performance**: candidate API p95 < 300 ms (no AI calls on the candidate path). Evaluation finishes within a few minutes. |
| NFR-6 | **Configurability**: the Workers AI model is a variable (`AI_MODEL`); `AI_MODE=mock` runs fully offline for local dev and tests. |
| NFR-7 | **Testability**: automated tests run in the real Workers runtime (Vitest + Miniflare) with D1 and Workflows. |
| NFR-8 | **Cost**: fits the Workers free/paid tiers; no always-on servers. |

## 6. Architecture

```
            Browser (admin console / candidate test — static assets)
                                │
                     Cloudflare Worker (Hono)
         ┌──────────────┬───────┴────────┬──────────────────┐
     /api/admin/*   /api/candidate/*  Static assets     Workflow binding
     (bearer key)   (invite token)    (public/)               │
         │               │                          EvaluationWorkflow
         └──────┬────────┘                          (durable, retried steps)
                │                                            │
           D1 (SQLite)  ◄────────────────────────────────────┤
                                                             │
                Workers AI  ◄── Question Generator agent     │
                            ◄── Answer Evaluator agent ◄─────┤
                            ◄── Report Writer agent   ◄──────┘
```

### Data model (D1)
`skills`, `assessments`, `assessment_skills`, `questions`, `candidates`,
`attempts`, `answers`, `attempt_events`, `skill_results`, `reports`.
See `migrations/0001_init.sql`.

### Attempt state machine
`invited → in_progress → submitted → evaluating → evaluated`
with side exits `revoked` (from invited), `expired` (invite not used in time)
and `failed` (evaluation error; can be retried → `evaluating`).

## 7. API overview

Admin (`Authorization: Bearer <ADMIN_API_KEY>`):

| Method | Path | Purpose |
|--------|------|---------|
| GET/POST | `/api/admin/skills` | list / create skills |
| PATCH/DELETE | `/api/admin/skills/:id` | update / delete |
| GET/POST | `/api/admin/assessments` | list / create |
| GET/PATCH | `/api/admin/assessments/:id` | detail (with skills + questions) / update draft |
| POST | `/api/admin/assessments/:id/publish` \| `/archive` | lifecycle |
| POST | `/api/admin/assessments/:id/questions` | add manual question |
| POST | `/api/admin/assessments/:id/generate-questions` | AI generation |
| PATCH/DELETE | `/api/admin/questions/:id` | edit / delete (draft only) |
| POST | `/api/admin/assessments/:id/invitations` | invite candidate → link |
| GET | `/api/admin/assessments/:id/attempts` | list attempts |
| GET | `/api/admin/attempts/:id` | full result |
| POST | `/api/admin/attempts/:id/revoke` \| `/reevaluate` | manage |
| PATCH | `/api/admin/answers/:id` | human override |

Candidate (token in path):

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/candidate/:token` | intro + status |
| POST | `/api/candidate/:token/start` | start timer, get questions |
| GET | `/api/candidate/:token/questions` | questions + saved answers |
| PUT | `/api/candidate/:token/answers/:questionId` | autosave answer |
| POST | `/api/candidate/:token/events` | integrity events |
| POST | `/api/candidate/:token/submit` | submit |

## 8. Out of scope for v1 / roadmap
- Sending invitation emails (Cloudflare Email Service or a provider).
- Executing candidate code against test cases in a sandbox (Cloudflare Containers / Sandbox SDK). v1 grades code by AI review only.
- Adaptive testing (next question difficulty depends on previous answers) — a natural fit for a per-attempt Durable Object / Agents SDK agent.
- SSO and multi-tenant organisations; per-user admin accounts and audit log.
- Live conversational "interview agent" over WebSockets.
- Analytics across candidates (question difficulty calibration, skill benchmarks).

## 9. Assumptions
- One organisation per deployment in v1.
- English-only content.
- AI grades are a first pass; a human reviews before any hiring decision.
