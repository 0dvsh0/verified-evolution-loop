import { defineAgent } from "eve";
import { MODEL, MODEL_CONTEXT_WINDOW_TOKENS } from "../../lib/model-config";

// Hidden mining subagent. `tool: false` hides it from the worker model; only
// the export_traces workflow tool reaches it via ctx.agent("trace-curator").
// It curates candidate records built deterministically in code — it never
// touches state directly.
export default defineAgent({
  description:
    "Trace curator: filters audit-trail candidates into informative RLVR episodes and act-vs-abstain pairs.",
  defaultTools: false,
  model: MODEL,
  modelContextWindowTokens: MODEL_CONTEXT_WINDOW_TOKENS,
  tool: false,
});
