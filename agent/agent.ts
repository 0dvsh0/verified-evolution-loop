import { defineAgent } from "eve";
import { MODEL, MODEL_CONTEXT_WINDOW_TOKENS } from "./lib/model-config";

export default defineAgent({
  description:
    "Verified Evolution Loop worker. Works only inside its deny-all sandbox and commits every mutation through the guarded_mutate workflow tool.",
  // Zero default trust surface: no built-in bash/write/edit tools. The worker
  // gets only the explicit read/inspect tools authored under agent/tools/.
  defaultTools: false,
  // Checkpoint upgrade = swap MODEL in lib/model-config.ts, then re-run
  // `eve eval --strict --repeat 3 distillation-prune`; schedules/prune-skills.ts
  // aggregates results into exports/prune-list.json (lib/skill-ablation.ts).
  model: MODEL,
  modelContextWindowTokens: MODEL_CONTEXT_WINDOW_TOKENS,
});
