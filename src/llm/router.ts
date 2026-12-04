import type { z } from "zod";
import type { Env } from "../env";
import { anthropicGatewayProvider } from "./providers/anthropicGateway";
import { gatewayCompatProvider } from "./providers/gatewayCompat";
import { mockProvider } from "./providers/mock";
import { workersAiProvider } from "./providers/workersAi";
import { extractJson, toLlmSchema } from "./schema";
import { type AgentRole, LlmError, type LlmProvider } from "./types";

export const DEFAULT_MODEL = "workers-ai:@cf/openai/gpt-oss-120b";

const PROVIDERS: Record<string, LlmProvider> = {
  [workersAiProvider.id]: workersAiProvider,
  [anthropicGatewayProvider.id]: anthropicGatewayProvider,
  [gatewayCompatProvider.id]: gatewayCompatProvider,
  [mockProvider.id]: mockProvider,
};

const ROLE_VAR: Record<AgentRole, keyof Env> = {
  generator: "LLM_GENERATOR",
  grader: "LLM_GRADER",
  reporter: "LLM_REPORTER",
  calibrator: "LLM_CALIBRATOR",
  scope_judge: "LLM_SCOPE_JUDGE",
};

export interface ModelRef {
  provider: string;
  model: string;
  spec: string;
}

/** Resolve "provider:model" for an agent: LLM_<ROLE> → LLM_DEFAULT → built-in default. */
export function resolveModel(env: Env, role: AgentRole): ModelRef {
  const spec = ((env[ROLE_VAR[role]] as string | undefined) || env.LLM_DEFAULT || DEFAULT_MODEL).trim();
  const i = spec.indexOf(":");
  if (i <= 0 || i === spec.length - 1) throw new LlmError(`Invalid model spec "${spec}" (expected provider:model)`, false);
  const provider = spec.slice(0, i);
  if (!PROVIDERS[provider]) {
    throw new LlmError(`Unknown LLM provider "${provider}" (known: ${Object.keys(PROVIDERS).join(", ")})`, false);
  }
  return { provider, model: spec.slice(i + 1), spec };
}

export function describeModels(env: Env): Record<AgentRole, string> {
  return {
    generator: resolveModel(env, "generator").spec,
    grader: resolveModel(env, "grader").spec,
    reporter: resolveModel(env, "reporter").spec,
    calibrator: resolveModel(env, "calibrator").spec,
    scope_judge: resolveModel(env, "scope_judge").spec,
  };
}

export interface AgentCall<T> {
  role: AgentRole;
  system: string;
  user: string;
  schemaName: string;
  schema: z.ZodType<T>;
  maxTokens: number;
  effort?: "low" | "medium" | "high";
  /** Deterministic output used by the mock provider. */
  mock: () => T;
}

/** Run an agent call and return output validated against `schema`; one corrective retry. */
export async function runAgent<T>(env: Env, call: AgentCall<T>): Promise<T> {
  const ref = resolveModel(env, call.role);
  const provider = PROVIDERS[ref.provider]!;
  const jsonSchema = toLlmSchema(call.schema);
  const history: { role: "user" | "assistant"; content: string }[] = [];
  let problem = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await provider.completeJson(
      env,
      ref.model,
      { system: call.system, user: call.user, schemaName: call.schemaName, jsonSchema, maxTokens: call.maxTokens, effort: call.effort, history },
      call.mock,
    );
    try {
      const parsed = call.schema.safeParse(extractJson(result.output));
      if (parsed.success) return parsed.data;
      problem = parsed.error.issues
        .slice(0, 6)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    const prior = typeof result.output === "string" ? result.output : JSON.stringify(result.output ?? "");
    history.push(
      { role: "assistant", content: prior.slice(0, 6000) },
      { role: "user", content: `That reply was rejected: ${problem}. Reply again with ONLY JSON that satisfies the schema and rules.` },
    );
  }
  throw new LlmError(`${call.role} agent (${ref.spec}) returned invalid output: ${problem}`);
}
