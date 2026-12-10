import { createOpenAI } from "@ai-sdk/openai";

// Model configuration (Module D.1 checkpoint-swap point). Latest release:
// Meta Muse Ember 1.1 via Meta's OpenAI-compatible API. Swap checkpoints by
// changing MODEL_SLUG + the factory call below, then re-run the skill-off
// ablation (`eve eval --strict --repeat 3 distillation-prune` with
// EVE_DISABLE_SKILLS set) — schedules/prune-skills.ts aggregates results.
//
// Key: META_MODEL_API_KEY (models.dev canonical) or META_API_KEY, from the
// server-process env (.env locally; deployment env in production).
export const MODEL_SLUG = "meta/muse-ember-1.1";
export const MODEL_CONTEXT_WINDOW_TOKENS = 1_048_576;

const meta = createOpenAI({
  name: "meta",
  baseURL: "https://api.meta.ai/v1",
  apiKey: process.env.META_MODEL_API_KEY ?? process.env.META_API_KEY,
});

export const MODEL = meta("muse-ember-1.1");

// Previous checkpoint selectable from the Control Room model selector
// (cookie `eve-checkpoint` → auth attributes → dynamic model in agent.ts).
export const MODEL_SLUG_PREVIOUS = "meta/muse-ember-1.0";
export const MODEL_PREVIOUS = meta("muse-ember-1.0");
