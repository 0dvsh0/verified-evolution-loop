---
description: "Use ONLY when <explicit trigger condition and repo/file precondition, e.g. editing authorization checks under src/auth/**>."
deferred: true
metadata:
  scope_paths: "<glob, e.g. src/auth/**>"
  origin_run_id: "<agent-run-id that produced this procedure>"
  target_eval_id: "<eval-case-id this skill makes pass>"
  min_model_baseline: "<model-slug the skill was measured against>"
---

# <Skill name> — when this applies

<One paragraph: the precondition in prose. If the precondition does not
hold, do not use this procedure.>

## Procedure

1. <Step 1 — concrete, ordered, checkable.>
2. <Step 2.>
3. Verify with <deterministic check / eval case>.

## Guardrails

- Never widen scope beyond `metadata.scope_paths`.
- Mutations still go through `guarded_mutate`; this skill never bypasses it.
- If a step's precondition fails mid-task, stop and escalate instead of
  improvising outside scope.
