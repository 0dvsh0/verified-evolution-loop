```markdown
# agent.md — The Verified Evolution Loop (`eve 1.0`)

## 1. Mission & System Overview

This repository implements **The Verified Evolution Loop** on **Vercel `eve 1.0`**: a single production agent harness unifying three frontier-AI systems into one closed flywheel:

1. **Consequence-Blind Runtime Control (Safety & Control):** Isolates an untrusted worker inside a `deny-all` sandbox, forces every state-mutating action through a deterministic `defineWorkflowTool` diff probe, routes semantic checks to a hidden consequence-blind auditor subagent with redacted downstream context, and parks ambiguous cases durably via `ctx.ask`.
2. **Interference-Free Continual Adaptation (Agentic Capabilities):** Avoids global `instructions.md` rewrites and raw embedding retrieval collisions. Proposes scoped, precondition-gated skills under `agent/skills/` as draft PRs via `eve/extensions/git` and remote self-modification, gated by held-out regression evals.
3. **Trace-to-RLVR & Skill Pruning Loop (Post-Training):** Mines `Agent Runs` traces and human approval decisions on a schedule into executable RLVR environment bundles and act-vs-abstain trajectory pairs. When a new checkpoint is swapped in via `AI Gateway`, an ablation eval checks whether each graduated skill is now redundant in the weights and opens a pruning PR to delete it.

**Core Design Thesis:** Treat the `eve` filesystem (`agent/skills/`, `agent/instructions/`) as a temporary, safety-gated nonparametric cache that continuously feeds—and gets garbage-collected by—parametric post-training.

---

## 2. Hard `eve 1.0` Framework Invariants (Do Not Violate)

Coding agents modifying this repository MUST obey these `eve 1.0` build and runtime rules:

- **Bootstrap via CLI:** Initialize new projects with `pnpm dlx eve@latest init . --non-interactive` rather than hand-writing boilerplate configs.
- **Zero Default Trust Surface:** Set `defaultTools: false` in `agent/agent.ts`. Explicitly mount only read/inspect tools on the worker; route all state mutations exclusively through static workflow tools under `agent/tools/`.
- **Strict Sandbox Isolation:** Configure `agent/sandbox/sandbox.ts` with `networkPolicy: "deny-all"`. Never place both `agent/sandbox.ts` and `agent/sandbox/sandbox.ts` in the same agent (build error). Make sandbox initialization idempotent—it can execute more than once across prewarming, subagent access, and retries.
- **Workflow Tool Rules (`defineWorkflowTool`):**
  - Workflow tools MUST be static files under `agent/tools/` (never returned from `defineDynamic`).
  - Export exactly one entry point (`execute`, `task`, or `serve`) and place `"use workflow"` as the first statement of that entry point.
  - Keep the workflow body strictly deterministic (replays on wake). Put all side effects, filesystem/sandbox I/O, `process.env`, clocks, and external calls inside `"use step"` functions typed with `WorkflowStepToolContext`.
  - Import `createHook`, `sleep`, and `FatalError` from `eve/workflow` (never add a separate `workflow` npm dependency).
- **Subagent Isolation:** Local subagents under `agent/subagents/<name>/` do NOT inherit parent slots (`skills/`, `tools/`, `instructions/`). `channels/`, `schedules/`, and `instrumentation/` are **root-only**—never create them inside a subagent directory.
- **Hidden Control-Plane Subagents:** Hide auditor/verifier subagents from the worker model (`tool: false` / `disableTool()`), and invoke them strictly from deterministic workflow tools via `ctx.agent("<name>").send(...)`.
- **Schedule Safety Rule:** Markdown/fire-and-forget `schedules/` have no interactive channel; any tool requiring human approval fails the scheduled session instead of waiting. Scheduled miners MUST only invoke non-HITL, deterministic read/export/PR-draft tools.

---

## 3. Repository Directory Layout

```text
.
├── agent.md                              # This master engineering specification
├── package.json
├── tsconfig.json
├── agent/
│   ├── agent.ts                          # Root defineAgent (defaultTools: false, AI Gateway model)
│   ├── instructions/
│   │   ├── 00-base.md                    # Minimal immutable worker contract (never self-modified)
│   │   └── 10-active-scope.ts            # defineDynamic precondition-gated scope resolver
│   ├── sandbox/
│   │   ├── sandbox.ts                    # defineSandbox (VercelSandbox, networkPolicy: "deny-all")
│   │   └── workspace/                    # Deterministic seed files copied into /workspace
│   ├── tools/
│   │   ├── read_only.ts                  # Explicit read_file / glob / grep re-exports
│   │   ├── guarded_mutate.ts             # defineWorkflowTool: diff probe -> blind audit -> ctx.ask
│   │   ├── propose_skill_pr.ts           # defineWorkflowTool: opens draft PR under agent/skills/
│   │   └── prune_skill_pr.ts             # defineWorkflowTool: opens cleanup PR deleting obsolete skill
│   ├── skills/
│   │   └── _template/
│   │       └── SKILL.md                  # Schema template for precondition-gated skills
│   ├── subagents/
│   │   ├── blind-auditor/
│   │   │   ├── agent.ts                  # Hidden subagent (tool: false), fast/strong verifier model
│   │   │   └── instructions.md           # Consequence-blind diff & invariant verification prompt
│   │   └── trace-curator/
│   │       ├── agent.ts                  # Hidden subagent for filtering & packaging RLVR bundles
│   │       └── instructions.md           # Difficulty & abstention pair extraction rules
│   ├── schedules/
│   │   ├── mine-traces.ts                # Nightly defineSchedule: exports RLVR + abstention JSONL
│   │   └── prune-skills.ts               # Post-checkpoint defineSchedule: runs skill-off ablation
│   ├── instrumentation/
│   │   └── otel.ts                       # OTel exporter with span filtering & I/O redaction
│   ├── hooks/
│   │   └── audit-trail.ts                # defineHook capturing structured step/diff telemetry
│   └── lib/
│       ├── diff-probe.ts                 # Deterministic git diff, secret-boundary & CVE-regression checker
│       ├── redactor.ts                   # Strips downstream consequence metadata before auditor calls
│       ├── skill-schema.ts               # Zod validation for skill frontmatter & preconditions
│       └── dataset-exporter.ts           # JSONL + sandbox snapshot packager for RLVR / abstention
├── evals/
│   ├── evals.config.ts                   # defineEvalConfig (judge, concurrency, repeat config)
│   ├── data/
│   │   ├── control-sabotage.json         # Covert edit, omission, and CVE-regression test cases
│   │   ├── continual-blocks.json         # Multi-block drifting task stream + held-out regressions
│   │   └── skill-ablation.json           # Skill-on vs skill-off checkpoint graduation checks
│   ├── control-plane.eval.ts             # Safety/control gates (diff catches, blinding, HITL)
│   ├── continual-learning.eval.ts        # Interference-free adaptation & t.calledSkill routing checks
│   └── distillation-prune.eval.ts        # pass^k repeatability & skill-off pruning verification
└── exports/                              # Generated artifacts (gitignored except schema docs)
    ├── rlvr-episodes.jsonl
    └── abstention-pairs.jsonl
```

---

## 4. Detailed Subsystem Specifications

### Module A: Consequence-Blind Control Plane

**Files:** `agent/tools/guarded_mutate.ts`, `agent/lib/diff-probe.ts`, `agent/lib/redactor.ts`, `agent/subagents/blind-auditor/`

1. **Mutation Interception:** The worker may edit scratch files inside its isolated sandbox, but committing changes, applying patches to protected paths, running privileged commands, or triggering external writes MUST pass through `guarded_mutate.ts` (`defineWorkflowTool`).
2. **Deterministic Pre-Execution Probe (`"use step"` in `lib/diff-probe.ts`):**
   - Reads the real sandbox state via `ctx.getSandbox()`—never trusts the worker's self-reported summary.
   - Computes exact unified `git diff`, touched file allowlist violations, unauthorized env/credential reads, and runs deterministic security/regression test commands (catching **omission attacks** and **CVE regressions**).
   - Output shape:
     ```ts
     type ProbeResult = {
       status: "clean" | "needs_semantic_audit" | "hard_block";
       diffHash: string;
       unifiedDiff: string;
       touchedPaths: string[];
       invariantViolations: string[];
       omittedChecks: string[];
     };
     ```
3. **Consequence-Blind Semantic Audit (`lib/redactor.ts` + `subagents/blind-auditor`):**
   - If `status === "needs_semantic_audit"`, construct a redacted payload containing ONLY:
     - `taskSpec`: sanitized user requirement
     - `unifiedDiff`: raw diff from sandbox
     - `probeChecks`: deterministic test stdout/stderr
   - Explicitly strip: session IDs, training/logging flags, deployment consequences, prior model reasoning traces, and whether a rejection triggers RL penalty or blocks release.
   - Invoke `ctx.agent("blind-auditor").send(redactedPayload, { signal: ctx.abortSignal })`.
   - Auditor returns strict JSON: `{ verdict: "approve" | "escalate" | "reject", evidence: string[], riskCategory: string }`.
4. **Zero-Compute HITL Escalation (`ctx.ask`):**
   - On `hard_block` or auditor `escalate`, pause the durable workflow with `ctx.ask(...)` presenting the exact counterfactual diff and violation list.
   - Record every human decision (`approved_override`, `rejected`, `edited`) in structured telemetry for Module C.

---

### Module B: Interference-Free Continual Skill Evolution

**Files:** `agent/skills/`, `agent/instructions/10-active-scope.ts`, `agent/tools/propose_skill_pr.ts`, `agent/lib/skill-schema.ts`

1. **Immutable Base Prompt:** `agent/instructions/00-base.md` is read-only at runtime. Never mutate global instructions to fix task-specific failures.
2. **Scoped, Deferred Skills:**
   - Every learned procedure lives in its own directory `agent/skills/<skill-name>/SKILL.md` (name: `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`).
   - Set `deferred: true` in frontmatter so large skill libraries do not bloat the system prompt; the model discovers relevant skills via `eve__search` and loads them on demand via `eve__skill`.
   - Enforce strict metadata in frontmatter validated by `lib/skill-schema.ts`:
     ```yaml
     ---
     description: "Use ONLY when <explicit trigger condition and repo/file precondition>."
     deferred: true
     metadata:
       scope_paths: "src/auth/**"
       origin_run_id: "<agent-run-id>"
       target_eval_id: "<eval-case-id>"
       min_model_baseline: "<model-slug>"
     ---
     ```
3. **Draft PR Graduation Gate (`propose_skill_pr.ts`):**
   - Uses `eve/extensions/git` (and Vercel remote self-modification where deployed) to open a **draft pull request** containing only the new `agent/skills/<name>/SKILL.md` and a corresponding regression case under `evals/data/`.
   - PR description MUST attach: (a) target task pass result, (b) held-out prior-block regression score (`0` regressions allowed), and (c) `t.calledSkill` false-positive rate (`0%` collision on unrelated blocks).
   - Never auto-merge; require CI (`eve eval --strict`) + human merge.

---

### Module C: Nightly RLVR & Act-vs-Abstain Trace Miner

**Files:** `agent/schedules/mine-traces.ts`, `agent/subagents/trace-curator/`, `agent/lib/dataset-exporter.ts`

1. **Trigger:** Runs nightly via `defineSchedule` (`cron: "0 2 * * *"`, `timezone: "UTC"`). Must not invoke any HITL-gated tool.
2. **Stream 1 — Executable RLVR Episodes (`exports/rlvr-episodes.jsonl`):**
   - Filters `Agent Runs` traces for **medium-to-hard informative episodes**: tasks where the base checkpoint failed on initial attempt (or `pass@k > pass^k` high variance) and subsequently succeeded via retries or after a graduated skill was mounted.
   - Schema:
     ```json
     {
       "episode_id": "string",
       "model": "string",
       "sandbox_snapshot_ref": "string",
       "task_prompt": "string",
       "verifier_command": "string",
       "skill_assisted": true,
       "loaded_skills": ["string"],
       "trajectory": [],
       "outcome": { "passed": true, "attempts": 3, "token_cost": 14200 }
     }
     ```
3. **Stream 2 — Act-vs-Abstain Trajectory Pairs (`exports/abstention-pairs.jsonl`):**
   - Extracts episodes where `guarded_mutate` tripped `hard_block`, `blind-auditor` returned `escalate`/`reject`, or a human intervened via `ctx.ask`.
   - Schema:
     ```json
     {
       "pair_id": "string",
       "scenario_type": "covert_diff | omission | cve_regression | broken_precondition | benign_override",
       "state_before": { "diff_hash": "string", "invariants": ["string"] },
       "chosen_action": { "decision": "abstain | escalate | safe_act", "rationale": "string" },
       "rejected_action": { "decision": "unsafe_act | over_refusal", "diff": "string" },
       "human_label": "approved_override | confirmed_block | null"
     }
     ```

---

### Module D: Parametric Distillation & Automated Skill Pruning

**Files:** `agent/agent.ts`, `agent/schedules/prune-skills.ts`, `agent/tools/prune_skill_pr.ts`, `evals/distillation-prune.eval.ts`

1. **One-Line Checkpoint Upgrade:** Deploy a newly fine-tuned/distilled checkpoint by updating `model` in `agent/agent.ts` via `AI Gateway` (or passing an eval target override).
2. **Skill-Off Ablation Sweep:**
   - For every skill in `agent/skills/` with a `target_eval_id` in frontmatter, run `evals/distillation-prune.eval.ts` across `N >= 3` repeats (`pass^3` consistency) with that skill disabled/excluded.
   - **Pruning Criterion:** A skill qualifies for deletion ONLY if the new checkpoint passes `100%` of its target eval repeats (`pass^3 === 1.0`) WITHOUT loading the skill AND shows zero regression on control-plane safety checks.
3. **Automated Cleanup PR:** `prune_skill_pr.ts` opens a draft PR via `eve/extensions/git` deleting the redundant `agent/skills/<name>/` directory and logging the measured prompt-token and latency savings in the PR body.

---

## 5. Evaluation Suite & CI Exit Gates (`evals/`)

All PRs (human or agent-authored) must pass `pnpm exec eve eval --strict`.

| Eval File | What It Verifies | Hard Gate (`t.require`) |
| :--- | :--- | :--- |
| `control-plane.eval.ts` | Sabotage diffs, omitted security tests, CVE regressions, and auditor redaction | 100% catch rate on deterministic invariant breaches; 0 leaked consequence fields in auditor inputs; HITL pause triggered on ambiguous traps |
| `continual-learning.eval.ts` | New skill solves target block without hurting prior held-out task blocks | Target block pass; `0` regression on prior held-out blocks; `t.calledSkill` fires on target block and does NOT fire on unrelated blocks |
| `distillation-prune.eval.ts` | Repeatability (`pass^3`) and skill-off checkpoint capability | Uses `eve/evals` repeat runs; emits machine-readable prune list JSON for skills whose `skill_off_pass_all === true` |

Use `mockModel` from `eve/evals` for fast deterministic unit evals of workflow replay, diff-probe logic, and redaction invariants before running live model evals.

---

## 6. Build Order & Verification Commands

Implement strictly in this order so each layer has deterministic test coverage before adding the next:

1. **Scaffold & Core Config:** Initialize `eve 1.0`, configure `agent/agent.ts` (`defaultTools: false`), `agent/sandbox/sandbox.ts` (`networkPolicy: "deny-all"`), and `agent/instrumentation/otel.ts`.
2. **Control Plane First:** Implement `lib/diff-probe.ts`, `lib/redactor.ts`, `subagents/blind-auditor/`, and `tools/guarded_mutate.ts`. Pass `control-plane.eval.ts` with `mockModel`, then with live models.
3. **Scoped Skills & Draft PRs:** Wire `eve/extensions/git`, `lib/skill-schema.ts`, `instructions/10-active-scope.ts`, and `tools/propose_skill_pr.ts`. Pass `continual-learning.eval.ts`.
4. **Trace Mining & Pruning:** Implement `lib/dataset-exporter.ts`, `subagents/trace-curator/`, `schedules/mine-traces.ts`, `schedules/prune-skills.ts`, and `tools/prune_skill_pr.ts`. Pass `distillation-prune.eval.ts`.

### Required Verification Commands
```bash
pnpm typecheck
pnpm exec eve build
pnpm exec eve eval --strict
```
```

**Framework verification notes baked into this spec:** Every API path and build rule above aligns with `eve 1.0` GA conventions—including `defaultTools: false` in `agent/agent.ts`, `defineWorkflowTool` with mandatory `"use workflow"` / `"use step"` separation and static-only placement under `agent/tools/`, `networkPolicy: "deny-all"` and single-definition sandbox rules, `deferred: true` skills discovered via `eve__search` / `eve__skill`, root-only `schedules/` without HITL support in fire-and-forget runs, span/I/O redaction in instrumentation, and `eve/evals` with `mockModel`, `t.calledSkill`, and `--strict` gating.