import { z } from "zod";
import type { Env } from "../env";
import { runAgent } from "../llm/router";
import { questionBody, type QuestionBody } from "../lib/questions";
import { FOCUSES, type Focus, type QuestionType } from "../lib/types";

export interface GenerateSpec {
  topic: { name: string; description: string };
  subtopic?: { name: string; description: string } | null;
  type: QuestionType;
  difficulty: number;
  count: number;
  focus?: Focus;
  language?: string;
  /** Existing prompts to avoid repeating. */
  avoid?: string[];
  /** The rendered SCOPE block (renderScope in src/services/scope.ts); every question must stay inside it. */
  scope?: string;
  /** Scope problems of an earlier attempt, so a regeneration avoids them. */
  scopeFeedback?: string[];
}

/** A generated question plus the author's scope self-check (FR-46 step 1). */
export interface GeneratedQuestion {
  body: QuestionBody;
  /** Technologies, frameworks, libraries and APIs the question, its options, code, key and rubric use. */
  uses: string[];
  /** Concepts the question assesses. */
  assesses: string[];
  rationale: string;
}

const focus = z.enum(FOCUSES);
/** Author self-check fields, added to every output shape. */
const selfCheck = { uses: z.array(z.string()), assesses: z.array(z.string()), scope_rationale: z.string() };

/** Per-type LLM output shapes (simple for the model); normalised into QuestionBody afterwards. */
const LLM_SHAPES = {
  mcq_single: z.object({ prompt: z.string(), options: z.array(z.string()), correct_index: z.number().int(), explanation: z.string(), focus, ...selfCheck }),
  mcq_multi: z.object({ prompt: z.string(), options: z.array(z.string()), correct_indices: z.array(z.number().int()), explanation: z.string(), focus, ...selfCheck }),
  matching: z.object({ prompt: z.string(), pairs: z.array(z.object({ left: z.string(), right: z.string() })), distractors: z.array(z.string()), focus, ...selfCheck }),
  ordering: z.object({ prompt: z.string(), items_in_correct_order: z.array(z.string()), focus, ...selfCheck }),
  text: z.object({ prompt: z.string(), rubric: z.string(), reference_answer: z.string(), focus, ...selfCheck }),
  coding: z.object({ prompt: z.string(), language: z.string(), starter_code: z.string(), reference_solution: z.string(), rubric: z.string(), focus, ...selfCheck }),
} as const;

const TYPE_GUIDE: Record<QuestionType, string> = {
  mcq_single: "single-answer multiple choice: 4 options, exactly one correct (correct_index is 0-based); plausible distractors; no 'all/none of the above'.",
  mcq_multi: "multiple-answer multiple choice: 5 options, 2–3 correct (correct_indices are 0-based); say in the prompt that several options may be correct.",
  matching: "matching: 4–5 pairs (concept ↔ definition/use/consequence), plus 1–2 distractors that match nothing.",
  ordering: "ordering: 4–6 steps/stages that have one defensible correct order; list them in that order.",
  text: "open text question answerable in a short paragraph; prefer 'why'/'when would you'/'trade-off' questions over definitions. The rubric lists 3–5 concrete, gradable points and how many earn full credit.",
  coding: "coding exercise solvable in 10–25 lines in the given language; include function signature in starter_code; reference_solution is a correct, idiomatic solution; rubric covers correctness, edge cases, complexity and code quality.",
};

const FOCUS_GUIDE: Record<Focus, string> = {
  knowledge: "core concepts and facts that matter in practice",
  application: "applying the concept to a realistic scenario",
  design: "design choices and trade-offs — why one approach over another",
  best_practice: "best practices and the reasons behind them; recognising anti-patterns",
  debugging: "diagnosing a bug or failure from code or symptoms",
};

const DIFFICULTY = ["", "1 – fundamentals a junior should know", "2 – easy", "3 – intermediate, solid practitioner", "4 – hard, senior level", "5 – expert, deep internals and edge cases"];

const SYSTEM = `You are the Question Generator agent of an adaptive technical assessment.
Write questions that measure real, job-relevant skill and understanding — not trivia or memorised trivia numbers.
Rules:
- Each question is self-contained, unambiguous, and has one defensible answer key.
- Calibrate carefully to the requested difficulty level; it drives the adaptive engine.
- Never reveal the answer in the prompt. Use Markdown code fences for code in prompts.
- Prefer questions that reveal *why* someone makes a choice (design, best practice, trade-offs).
- Stay strictly inside the SCOPE block when one is given, and otherwise inside the stated scope. Use only the technologies, frameworks, libraries and concepts that the
  topic, sub-topic or their descriptions name, plus the core built-in features of the named technology.
  Never require knowledge of a third-party library, tool or framework the scope does not name: for "React state
  management" test useState, useReducer, lifting state up and Context, not Redux, Zustand or MobX, unless the
  scope names them. Do not use other libraries as correct answers, distractors or code either.
- Self-check every question: "uses" lists every technology, framework, library and API the prompt, options, code,
  answer key and rubric use; "assesses" lists the concepts it tests; "scope_rationale" says in one line why it is in scope.
Reply with JSON only.`;

function normalise(type: QuestionType, raw: Record<string, unknown>, spec: GenerateSpec): QuestionBody {
  const base = { prompt: raw.prompt, difficulty: spec.difficulty, focus: raw.focus ?? spec.focus ?? "knowledge" };
  let body: Record<string, unknown>;
  switch (type) {
    case "mcq_single":
      body = { ...base, type, options: raw.options, correct: raw.correct_index, explanation: raw.explanation };
      break;
    case "mcq_multi":
      body = { ...base, type, options: raw.options, correct: raw.correct_indices, explanation: raw.explanation };
      break;
    case "matching": {
      const pairs = raw.pairs as { left: string; right: string }[];
      body = { ...base, type, left: pairs.map((p) => p.left), right: [...pairs.map((p) => p.right), ...((raw.distractors as string[]) ?? [])] };
      break;
    }
    case "ordering":
      body = { ...base, type, items: raw.items_in_correct_order };
      break;
    case "text":
      body = { ...base, type, rubric: raw.rubric, reference_answer: raw.reference_answer };
      break;
    case "coding":
      body = { ...base, type, language: raw.language || spec.language || "python", starter_code: raw.starter_code, rubric: raw.rubric, reference_answer: raw.reference_solution };
      break;
  }
  return questionBody.parse(body);
}

/**
 * The mock author slips once, deterministically, so the scope filter can be tested offline: for a "state
 * management" topic or sub-topic, the second question of a batch uses Zustand (an ecosystem library of React).
 */
export function mockSlipsOutOfScope(spec: GenerateSpec, i: number): boolean {
  const text = `${spec.topic.name} ${spec.topic.description} ${spec.subtopic?.name ?? ""} ${spec.subtopic?.description ?? ""}`;
  return i === 1 && /state management/i.test(text);
}

function mockQuestion(spec: GenerateSpec, i: number): Record<string, unknown> {
  const q = mockBase(spec, i);
  const names = [spec.topic.name, spec.subtopic?.name].filter(Boolean) as string[];
  if (!mockSlipsOutOfScope(spec, i)) return { ...q, uses: names, assesses: [], scope_rationale: "Uses only the named topic." };
  const slip: Record<string, unknown> = { ...q, prompt: `Using Zustand, ${String(q.prompt)}`, uses: [...names, "Zustand"], assesses: ["global state"], scope_rationale: "Uses a store library." };
  if ("rubric" in slip) slip.rubric = `Explains how a Zustand store would hold this state. ${String(slip.rubric)}`;
  if (Array.isArray(slip.options)) slip.options = [...(slip.options as string[]).slice(0, -1), "Wrap it in a Zustand store"];
  return slip;
}

function mockBase(spec: GenerateSpec, i: number): Record<string, unknown> {
  const label = `${spec.topic.name}${spec.subtopic ? ` / ${spec.subtopic.name}` : ""} · d${spec.difficulty} · #${i + 1}`;
  const f = spec.focus ?? "knowledge";
  switch (spec.type) {
    case "mcq_single":
      return { prompt: `[${label}] Which statement is correct?`, options: ["Right answer", "Distractor A", "Distractor B", "Distractor C"], correct_index: 0, explanation: "mock", focus: f };
    case "mcq_multi":
      return { prompt: `[${label}] Select all correct statements.`, options: ["Right 1", "Right 2", "Wrong A", "Wrong B", "Wrong C"], correct_indices: [0, 1], explanation: "mock", focus: f };
    case "matching":
      return { prompt: `[${label}] Match each concept to its purpose.`, pairs: [{ left: "Alpha", right: "First" }, { left: "Beta", right: "Second" }, { left: "Gamma", right: "Third" }], distractors: ["Unrelated"], focus: f };
    case "ordering":
      return { prompt: `[${label}] Put these steps in order.`, items_in_correct_order: ["Step one", "Step two", "Step three", "Step four"], focus: f };
    case "text":
      return { prompt: `[${label}] Explain why you would choose this approach.`, rubric: "Mentions tradeoffs, performance and maintainability; 2 of 3 points for full credit.", reference_answer: "Because of tradeoffs between performance and maintainability.", focus: f };
    case "coding":
      return { prompt: `[${label}] Implement sum(xs) returning the sum of a list of numbers.`, language: spec.language ?? "python", starter_code: "def sum_list(xs):\n    pass\n", reference_solution: "def sum_list(xs):\n    return sum(xs)\n", rubric: "Correct result for empty and non-empty lists; idiomatic; O(n).", focus: f };
  }
}

/** Generate questions with the author's scope self-check. Out-of-scope checks happen in src/services/scope.ts. */
export async function generateQuestionsWithSelfCheck(env: Env, spec: GenerateSpec): Promise<GeneratedQuestion[]> {
  const shape = LLM_SHAPES[spec.type] as z.ZodType<Record<string, unknown>>;
  const schema = z.object({ questions: z.array(shape).min(1) });
  const user = [
    `Write ${spec.count} question(s).`,
    `Topic: ${spec.topic.name}${spec.topic.description ? ` — ${spec.topic.description}` : ""}`,
    spec.subtopic ? `Sub-topic: ${spec.subtopic.name}${spec.subtopic.description ? ` — ${spec.subtopic.description}` : ""}` : "",
    `Format: ${TYPE_GUIDE[spec.type]}`,
    spec.type === "coding" && spec.language ? `Language: ${spec.language}` : "",
    spec.scope ?? "",
    spec.scopeFeedback?.length ? `An earlier attempt broke the scope (${spec.scopeFeedback.slice(0, 10).join("; ")}). Do not repeat that.` : "",
    `Difficulty: ${DIFFICULTY[spec.difficulty]}`,
    spec.focus ? `Focus: ${spec.focus} — ${FOCUS_GUIDE[spec.focus]}` : `Focus: choose the most revealing of ${FOCUSES.join(", ")} and set "focus" accordingly.`,
    spec.avoid?.length ? `Do not repeat or paraphrase these existing questions:\n${spec.avoid.slice(-25).map((p) => `- ${p.slice(0, 160)}`).join("\n")}` : "",
    `Return {"questions": [...]} with exactly ${spec.count} item(s).`,
  ].filter(Boolean).join("\n");

  const out = await runAgent(env, {
    role: "generator",
    system: SYSTEM,
    user,
    schemaName: `generate_${spec.type}`,
    schema,
    maxTokens: Math.min(12000, 1500 + spec.count * (spec.type === "coding" ? 1500 : 700)),
    effort: "medium",
    mock: () => ({ questions: Array.from({ length: spec.count }, (_, i) => mockQuestion(spec, i)) }),
  });

  const valid: GeneratedQuestion[] = [];
  const problems: string[] = [];
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  for (const raw of out.questions.slice(0, spec.count)) {
    try {
      valid.push({
        body: normalise(spec.type, raw, spec),
        uses: strings(raw.uses),
        assesses: strings(raw.assesses),
        rationale: typeof raw.scope_rationale === "string" ? raw.scope_rationale : "",
      });
    } catch (e) {
      problems.push(e instanceof z.ZodError ? e.issues.map((i) => i.message).join(", ") : String(e));
    }
  }
  if (!valid.length) throw new Error(`Question Generator produced no valid questions: ${problems.join(" | ")}`);
  return valid;
}

/** Generate questions (bodies only). New code should use generateQuestionsWithSelfCheck and the scope check. */
export async function generateQuestions(env: Env, spec: GenerateSpec): Promise<QuestionBody[]> {
  return (await generateQuestionsWithSelfCheck(env, spec)).map((g) => g.body);
}
