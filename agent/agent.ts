import { defineAgent, defineDynamic } from "eve";
import {
  MODEL,
  MODEL_CONTEXT_WINDOW_TOKENS,
  MODEL_PREVIOUS,
  MODEL_SLUG_PREVIOUS,
} from "./lib/model-config";

export default defineAgent({
  description:
    "Verified Evolution Loop worker. Works only inside its deny-all sandbox and commits every mutation through the guarded_mutate workflow tool.",
  // Zero default trust surface: no built-in bash/write/edit tools. The worker
  // gets only the explicit read/inspect tools authored under agent/tools/.
  defaultTools: false,
  // Checkpoint selection: Control Room cookie `eve-checkpoint` → auth
  // attributes (channels/eve.ts) → dynamic model here. Default MODEL_SLUG.
  // Permanent swap = change MODEL_SLUG in lib/model-config.ts, then re-run
  // `eve eval --strict --repeat 3 distillation-prune`; schedules/prune-skills.ts
  // aggregates results into exports/prune-list.json (lib/skill-ablation.ts).
  model: defineDynamic((ctx) => ({
    model:
      ctx.session.auth.current?.attributes?.checkpoint === MODEL_SLUG_PREVIOUS
        ? MODEL_PREVIOUS
        : MODEL,
    modelContextWindowTokens: MODEL_CONTEXT_WINDOW_TOKENS,
  })),
});
