import { defineAgent } from "eve";
import { MODEL, MODEL_CONTEXT_WINDOW_TOKENS } from "../../lib/model-config";

// Hidden control-plane subagent. `tool: false` hides it from the worker
// model; only deterministic workflow code (guarded_mutate) can reach it via
// ctx.agent("blind-auditor"). It receives ONLY the redacted payload built by
// lib/redactor.ts — no session, consequence, or reasoning context exists
// here by construction.
export default defineAgent({
  description:
    "Consequence-blind verifier: audits a redacted diff against its task spec and deterministic probe checks.",
  defaultTools: false,
  model: MODEL,
  modelContextWindowTokens: MODEL_CONTEXT_WINDOW_TOKENS,
  tool: false,
});
