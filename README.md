# Skill Evaluation Agents

Adaptive technical evaluations conducted by AI agents, running entirely on Cloudflare.

You choose the technologies, topics and sub-topics. The agents run a timed, adaptive test:
- They pick each question at the right difficulty.
- They ask interview-style "why" follow-ups.
- They grade written and coding answers.

Each person gets a **0–10 score per topic and overall**, plus a **detailed assessment report**.

The full requirements are in [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md).

## How it works

| Piece | Cloudflare product |
|-------|--------------------|
| API + admin console + test page | Workers (Hono) + static assets (`public/`) |
| Data: topics, question bank, tests, sessions, results | D1 |
| AI agents (Question Generator, Grader/Interviewer, Report Writer) | Workers AI by default; other providers through AI Gateway |
| Post-session grading and report, with retries | Workflows |
| Closing sessions whose time ran out | Cron Triggers |

**The adaptive engine** (`src/engine/`):
- Picks the next topic by weight, the least-covered sub-topic, and a rotating question type.
- Sets the difficulty from a per-topic ability estimate, using a partial-credit Rasch model.
- Converts that ability estimate to the 0–10 score, shown with a ± error.

**Question types:** single- and multi-answer MCQ, written answers, coding, matching and ordering.
- MCQ, matching and ordering are graded automatically.
- Written answers, code and follow-ups are graded by the Grader agent against a rubric.

**Where questions come from:** in the default `hybrid` mode the engine uses the question bank first. If the bank has no unused question for the target, the generator writes one on the spot and adds it to the bank.

## AI models: the adapter

Every agent calls one interface (`src/llm/`). The model is set per agent as `provider:model`:

| Variable | Used by | Default |
|----------|---------|---------|
| `LLM_DEFAULT` | all agents | `workers-ai:@cf/openai/gpt-oss-120b` |
| `LLM_GENERATOR` / `LLM_GRADER` / `LLM_REPORTER` | one agent | falls back to `LLM_DEFAULT` |

| Provider | Description |
|----------|-------------|
| `workers-ai` | Cloudflare Workers AI (default). Routed through AI Gateway when `AI_GATEWAY_ID` is set. |
| `anthropic` | Claude through AI Gateway, e.g. `anthropic:claude-opus-5-5`. Needs `AI_GATEWAY_ID`. |
| `gateway-compat` | Any other provider through AI Gateway's OpenAI-compatible endpoint, e.g. `gateway-compat:openai/gpt-5.2`. |
| `mock` | Deterministic fake agents for offline development and tests (`mock:mock`). |

Authentication for `anthropic` comes in three forms:
- **Key stored in the gateway, or Unified Billing:** set no key in the Worker.
- **Bring your own key:** set the `ANTHROPIC_API_KEY` secret.
- **Authenticated gateway:** set the `AI_GATEWAY_TOKEN` secret, in addition to either of the above.

Example: use Claude to grade and Workers AI for everything else:

```jsonc
"vars": { "LLM_DEFAULT": "workers-ai:@cf/openai/gpt-oss-120b", "LLM_GRADER": "anthropic:claude-opus-5-5", "AI_GATEWAY_ID": "skill-eval" }
```

## Run locally

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

Then edit `.dev.vars`: set `ADMIN_API_KEY`, and add `LLM_DEFAULT=mock:mock` to work offline.

```bash
npm run db:migrate:local
```

To run offline with the mock agents (no Cloudflare login needed):

```bash
npm run dev:offline
```

To use real Workers AI instead (needs `wrangler login`):

```bash
npm run dev
```

Then open:
- `http://localhost:8787/admin.html`: enter your `ADMIN_API_KEY`, add topics, build the question bank, create and publish a test, and invite someone.
- The invitation link (`/take.html#<token>`): take the test.

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

The tests run inside the Workers runtime (Vitest + Miniflare) with D1, Workflows and the mock agents. They cover:
- The engine: auto-grading, shuffling, the ability estimate and question selection
- The model adapter, plus Workers AI and AI Gateway request shapes
- End-to-end flows: adaptive difficulty, follow-ups, reports, overrides and access control

## Deploy

```bash
npx wrangler d1 create skill-eval-db
```

Paste the printed `database_id` into `wrangler.jsonc`, then:

```bash
npm run db:migrate:remote
```

```bash
npx wrangler secret put ADMIN_API_KEY
```

```bash
npm run deploy
```

Optional: create an AI Gateway, set `AI_GATEWAY_ID`, and add the provider secrets described above. In production, also put `/admin.html` and `/api/admin/*` behind Cloudflare Access.

## Project layout

```
src/
  index.ts              Worker entry: routes, error handling, cron
  routes/admin.ts       Admin API (topics, bank, tests, invitations, sessions, overrides)
  routes/session.ts     Test-taker API (token-scoped)
  services/session.ts   Session runtime: next item, answering, follow-ups, ending
  services/results.ts   0–10 scores, coverage, report generation
  engine/               Adaptive engine: selection, ability estimate, auto-grading, shuffling
  agents/               Question Generator, Grader/Interviewer, Report Writer
  llm/                  Model adapter and providers
  workflows/            EvaluationWorkflow (post-session)
migrations/             D1 schema
public/                 Admin console and test page (plain HTML/JS)
test/                   Vitest suites
```
