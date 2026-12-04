import type { LanguageModelV4 } from "@ai-sdk/provider";
import { createAI } from "agents/models/ai-sdk";
import type { Env } from "../../env";
import { DEFAULT_MODEL } from "../../llm/router";
import { LlmError } from "../../llm/types";
import { createStaffMockModel } from "./mockModel";
import type { StaffMode } from "./modes";

export interface StaffModel {
  model: LanguageModelV4;
  /** The "provider:model" spec, recorded in agent_runs. */
  spec: string;
  mock: boolean;
}

/**
 * The staff assistants' model, from the same "provider:model" settings as the other agents:
 * LLM_STAFF → LLM_DEFAULT → the built-in default.
 *  - workers-ai:@cf/…        → Workers AI through createAI (and AI Gateway when AI_GATEWAY_ID is set)
 *  - anthropic:<model>       → AI Gateway catalog id "anthropic/<model>" (needs AI_GATEWAY_ID)
 *  - gateway-compat:<a>/<m>  → AI Gateway catalog id "<a>/<m>" (needs AI_GATEWAY_ID)
 *  - mock:<anything>         → the deterministic offline script (mock:fail throws)
 */
export function resolveStaffModel(env: Env, mode: StaffMode): StaffModel {
  const spec = (env.LLM_STAFF || env.LLM_DEFAULT || DEFAULT_MODEL).trim();
  const i = spec.indexOf(":");
  if (i <= 0 || i === spec.length - 1) throw new LlmError(`Invalid model spec "${spec}" (expected provider:model)`, false);
  const provider = spec.slice(0, i);
  const id = spec.slice(i + 1);
  if (provider === "mock") return { model: createStaffMockModel(mode, id), spec, mock: true };
  const gateway = env.AI_GATEWAY_ID || undefined;
  const ai = createAI({ binding: env.AI, ...(gateway ? { gateway } : {}) });
  switch (provider) {
    case "workers-ai":
      return { model: ai.languageModel(id as string), spec, mock: false };
    case "anthropic":
    case "gateway-compat": {
      if (!gateway) throw new LlmError(`${provider} models need AI_GATEWAY_ID`, false);
      const catalogId = provider === "anthropic" ? `anthropic/${id}` : id;
      return { model: ai.languageModel(catalogId as string), spec, mock: false };
    }
    default:
      throw new LlmError(`Unknown LLM provider "${provider}" for the staff assistants`, false);
  }
}
