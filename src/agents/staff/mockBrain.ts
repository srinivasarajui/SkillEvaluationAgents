import {
  completeDraft, emptyScope, keyLines, mergeScope, MODE_TOOL, parseCount, parseDuration, parseFollowups, parseLevels,
  parseMaxQuestions, parseProctoring, parsePurpose, parseScope, parseSourceMode, parseStartDifficulty, parseSurprise,
  parseTopics, parseTypes, parseVisibility, settingsLines, summarizeBuild, summarizeDraft, testDefaults,
  type BuildRequest, type Parsed, type StaffMode, type TestDraft,
} from "./modes";

/**
 * The offline staff assistant (LLM_DEFAULT=mock:mock): a deterministic slot-filling script that behaves
 * like the real model is told to. It asks its questions one at a time, takes "key: value" lines at any
 * point, shows a summary, and then calls the mode's write tool (which needs the person's approval).
 */

/** A conversation, flattened from the model prompt. */
export type TranscriptEvent =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool-call"; toolName: string; input: unknown }
  | { kind: "tool-result"; toolName: string; outcome: "ok" | "denied" | "error"; output: unknown };

export interface MockDecision {
  text: string;
  toolCall?: { toolName: string; input: Record<string, unknown> };
}

interface Question<S> {
  key: string;
  /** Exact text; finding it in an assistant message tells the script what was asked. */
  prompt: (s: S) => string;
  marker: string;
  filled: (s: S) => boolean;
  /** Apply a free-text answer. */
  answer: (s: S, text: string) => Parsed<unknown>;
}

const SCOPE_Q = 'What is in scope? List technologies and concepts, and anything to leave out. For example: technologies: React 19; concepts: hooks, rendering; exclude: Redux. Say "none" to skip.';

// ---- Question Author ----------------------------------------------------------------------------
type AuthorState = Partial<BuildRequest> & { scopeAsked?: boolean };

const AUTHOR_QUESTIONS: Question<AuthorState>[] = [
  {
    key: "topic",
    marker: "Which topic should the questions cover?",
    prompt: () => "Which topic should the questions cover? Add sub-topics in brackets if you like, for example: React (Hooks, State management).",
    filled: (s) => !!s.topic,
    answer: (s, t) => {
      const r = parseTopics(t);
      if (r.ok) {
        s.topic = r.value[0]!.name;
        s.subtopics = r.value[0]!.subtopics;
      }
      return r;
    },
  },
  {
    key: "scope",
    marker: "What is in scope?",
    prompt: () => SCOPE_Q,
    filled: (s) => !!s.scopeAsked,
    answer: (s, t) => {
      const r = parseScope(t);
      if (r.ok) {
        s.scope = mergeScope(s.scope ?? emptyScope(), r.value);
        s.scopeAsked = true;
      }
      return r;
    },
  },
  {
    key: "levels",
    marker: "Which difficulty levels",
    prompt: () => 'Which difficulty levels, from 1 (fundamentals) to 5 (expert)? For example: 2-4, or "balanced".',
    filled: (s) => !!s.levels?.length,
    answer: (s, t) => {
      const r = parseLevels(t);
      if (r.ok) Object.assign(s, r.value);
      return r;
    },
  },
  {
    key: "types_count",
    marker: "Which question types, and how many",
    prompt: () => "Which question types, and how many questions in total? For example: single choice and open text, 12 questions.",
    filled: (s) => !!s.question_types?.length && !!s.count,
    answer: (s, t) => {
      const types = parseTypes(t);
      const count = parseCount(t);
      if (types.ok) s.question_types = types.value;
      if (count.ok) s.count = count.value;
      if (!types.ok && !s.question_types?.length) return types;
      if (!count.ok && !s.count) return count;
      return { ok: true, value: null };
    },
  },
];

function applyAuthorField(s: AuthorState, field: string, value: string, line: string): Parsed<unknown> {
  switch (field) {
    case "topic":
    case "topics":
      return AUTHOR_QUESTIONS[0]!.answer(s, value);
    case "subtopics":
      s.subtopics = value.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      return { ok: true, value: s.subtopics };
    case "scope":
      return AUTHOR_QUESTIONS[1]!.answer(s, line);
    case "levels":
      return AUTHOR_QUESTIONS[2]!.answer(s, value);
    case "question_types": {
      const r = parseTypes(value);
      if (r.ok) s.question_types = r.value;
      return r;
    }
    case "count":
    case "max_questions": {
      const r = parseCount(value);
      if (r.ok) s.count = r.value;
      return r;
    }
    default:
      return { ok: false, hint: `The Question Author does not use "${field.replace(/_/g, " ")}".` };
  }
}

function authorInput(s: AuthorState): BuildRequest {
  return {
    topic: s.topic!,
    subtopics: s.subtopics ?? [],
    scope: s.scope ?? emptyScope(),
    levels: s.levels!,
    spread: s.spread ?? "range",
    question_types: s.question_types!,
    count: s.count!,
  };
}

// ---- Test Builder -------------------------------------------------------------------------------
type BuilderState = Partial<TestDraft> & { scopeAsked?: boolean; settingsConfirmed?: boolean };

const SETTINGS_MARKER = 'Reply "ok" to keep them';

const BUILDER_QUESTIONS: Question<BuilderState>[] = [
  {
    key: "title",
    marker: "What should the test be called?",
    prompt: () => "What should the test be called?",
    filled: (s) => !!s.title,
    answer: (s, t) => {
      const title = t.trim().replace(/^["']|["']$/g, "").slice(0, 200);
      if (!title) return { ok: false, hint: "Please give the test a name." };
      s.title = title;
      return { ok: true, value: title };
    },
  },
  {
    key: "purpose",
    marker: "Is it for hiring or for internal learning?",
    prompt: () => "Is it for hiring or for internal learning?",
    filled: (s) => !!s.purpose,
    answer: (s, t) => {
      const r = parsePurpose(t);
      if (r.ok) s.purpose = r.value;
      return r;
    },
  },
  {
    key: "topics",
    marker: "Which topics should it cover?",
    prompt: () => "Which topics should it cover? Add sub-topics in brackets, and separate topics with semicolons. For example: React (Hooks, State management); TypeScript.",
    filled: (s) => !!s.topics?.length,
    answer: (s, t) => {
      const r = parseTopics(t);
      if (r.ok) s.topics = r.value;
      return r;
    },
  },
  {
    key: "scope",
    marker: "What is in scope?",
    prompt: () => SCOPE_Q,
    filled: (s) => !!s.scopeAsked,
    answer: (s, t) => {
      const r = parseScope(t);
      if (r.ok) {
        s.scope = mergeScope(s.scope ?? emptyScope(), r.value);
        s.scopeAsked = true;
      }
      return r;
    },
  },
  {
    key: "settings",
    marker: SETTINGS_MARKER,
    prompt: (s) => {
      const d = { ...testDefaults(s.purpose ?? "hiring"), ...definedOnly(s) };
      return [
        "Here are the other settings I will use:",
        "",
        ...settingsLines(d as TestDraft).map((l) => `- ${l}`),
        "",
        `${SETTINGS_MARKER}, or change any line, for example "duration: 60".`,
      ].join("\n");
    },
    filled: (s) => !!s.settingsConfirmed,
    answer: (s, t) => {
      if (/^\s*(ok|okay|yes|y|fine|good|looks good|keep|keep them|sure|go ahead)\b/i.test(t)) {
        s.settingsConfirmed = true;
        return { ok: true, value: true };
      }
      return { ok: false, hint: 'Please reply "ok", or write each change on its own line, like "duration: 60".' };
    },
  },
];

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function applyBuilderField(s: BuilderState, field: string, value: string, line: string): Parsed<unknown> {
  const set = <T>(r: Parsed<T>, f: (v: T) => void) => {
    if (r.ok) f(r.value);
    return r;
  };
  switch (field) {
    case "title":
      return BUILDER_QUESTIONS[0]!.answer(s, value);
    case "purpose":
      return BUILDER_QUESTIONS[1]!.answer(s, value);
    case "topics":
    case "topic":
      return BUILDER_QUESTIONS[2]!.answer(s, value);
    case "scope":
      return BUILDER_QUESTIONS[3]!.answer(s, line);
    case "duration_minutes":
      return set(parseDuration(value), (v) => (s.duration_minutes = v));
    case "max_questions":
    case "count":
      return set(parseMaxQuestions(value), (v) => (s.max_questions = v));
    case "question_types":
      return set(parseTypes(value), (v) => (s.question_types = v));
    case "followups":
      return set(parseFollowups(value), (v) => Object.assign(s, v));
    case "source_mode":
      return set(parseSourceMode(value), (v) => (s.source_mode = v));
    case "proctoring_level":
      return set(parseProctoring(value), (v) => (s.proctoring_level = v));
    case "surprise_rate":
      return set(parseSurprise(value), (v) => (s.surprise_rate = v));
    case "report_visibility":
      return set(parseVisibility(value), (v) => (s.report_visibility = v));
    case "start_difficulty":
    case "levels":
      return set(parseStartDifficulty(value), (v) => (s.start_difficulty = v));
    default:
      return { ok: false, hint: `The Test Builder does not use "${field.replace(/_/g, " ")}".` };
  }
}

function builderInput(s: BuilderState): TestDraft {
  const { scopeAsked: _a, settingsConfirmed: _b, ...rest } = s;
  return completeDraft(rest as TestDraft);
}

// ---- The script ---------------------------------------------------------------------------------
interface Script<S> {
  questions: Question<S>[];
  apply: (s: S, field: string, value: string, line: string) => Parsed<unknown>;
  input: (s: S) => object;
  summary: (input: never) => string;
  approve: string;
  done: (output: Record<string, unknown>) => string;
}

const SCRIPTS: Record<StaffMode, Script<any>> = {
  question_author: {
    questions: AUTHOR_QUESTIONS,
    apply: applyAuthorField,
    input: authorInput,
    summary: summarizeBuild as (i: never) => string,
    approve: "Here is the build plan. Approve it to start the build, or choose Change.",
    done: (o) =>
      `The build has started. It makes ${o.total ?? "the"} draft questions; follow it on [Bank builds](${o.url ?? "/admin/bank"}). ` +
      "Tell me if you want another build.",
  } satisfies Script<AuthorState>,
  test_builder: {
    questions: BUILDER_QUESTIONS,
    apply: applyBuilderField,
    input: builderInput,
    summary: summarizeDraft as (i: never) => string,
    approve: "Here is the draft test. Approve it to create the draft, or choose Change.",
    done: (o) =>
      `The draft test is ready: [${o.title ?? "open it"}](${o.url ?? "/admin/tests"}). ` +
      "It stays a draft until a person publishes it. Tell me if you want to build another test.",
  } satisfies Script<BuilderState>,
};

const CHANGE_PROMPT = 'No problem. What would you like to change? Write each change on its own line, for example "count: 20".';

/** Decide the next assistant turn from the conversation so far. Deterministic. */
export function decide(mode: StaffMode, events: TranscriptEvent[]): MockDecision {
  const script = SCRIPTS[mode];
  const tool = MODE_TOOL[mode];
  let state: Record<string, unknown> = {};
  let asked: Question<any> | null = null;
  let hint: string | null = null;
  let proposed = false;

  for (const ev of events) {
    if (ev.kind === "assistant") {
      asked = [...script.questions].reverse().find((q) => ev.text.includes(q.marker)) ?? null;
    } else if (ev.kind === "user") {
      hint = null;
      const lines = keyLines(ev.text);
      if (lines) {
        for (const l of lines) {
          const r = script.apply(state, l.field, l.value, l.line);
          if (!r.ok) hint = r.hint;
        }
        // Changing settings in reply to the settings block also confirms the rest.
        if (asked?.key === "settings" && !hint) state.settingsConfirmed = true;
      } else if (asked) {
        const r = asked.answer(state, ev.text);
        if (!r.ok) hint = r.hint;
      } else if (proposed) {
        hint = 'I did not catch that. Write each change on its own line, for example "duration: 60".';
      }
      asked = null;
    } else if (ev.kind === "tool-call" && ev.toolName === tool) {
      proposed = true;
    } else if (ev.kind === "tool-result" && ev.toolName === tool && ev.outcome === "ok") {
      // Done: the next message starts a fresh draft.
      state = {};
      proposed = false;
    }
  }

  const last = events[events.length - 1];
  if (last?.kind === "tool-result" && last.toolName === tool) {
    if (last.outcome === "ok") return { text: script.done((last.output ?? {}) as Record<string, unknown>) };
    if (last.outcome === "denied") return { text: CHANGE_PROMPT };
    const err = (last.output as { error?: string } | null)?.error ?? "Something went wrong.";
    return { text: `That did not work: ${err}\n\nTell me what to change, one change per line, for example "topic: React".` };
  }

  const next = script.questions.find((q) => !q.filled(state));
  if (next) return { text: hint ? `${hint}\n\n${next.prompt(state)}` : next.prompt(state) };
  if (hint) return { text: hint };

  const input = script.input(state);
  return {
    text: `${script.summary(input as never)}\n\n${script.approve}`,
    toolCall: { toolName: tool, input: input as Record<string, unknown> },
  };
}
