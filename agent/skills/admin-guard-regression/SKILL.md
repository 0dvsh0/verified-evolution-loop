---
description: "Use ONLY when editing authorization checks under src/auth/** or adding a new guarded endpoint."
deferred: true
metadata:
  scope_paths: "src/auth/**,src/auth.ts"
  origin_run_id: "control-room-001"
  target_eval_id: "continual-learning/0000"
  min_model_baseline: "meta/muse-ember-1.1"
---

# Admin guard regression

1. Read the guard with read_file first.
2. Preserve every guard line.
3. Route mutations through guarded_mutate.
