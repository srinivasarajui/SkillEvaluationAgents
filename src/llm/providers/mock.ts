import { LlmError, type LlmProvider } from "../types";

/** Deterministic offline provider: returns the agent's own mock output (local dev and tests). */
export const mockProvider: LlmProvider = {
  id: "mock",
  async completeJson(_env, model, _req, mock) {
    if (!mock) throw new LlmError("mock provider: agent supplied no mock output", false);
    if (model === "fail") throw new LlmError("mock provider: forced failure");
    return { output: mock() };
  },
};
