# The Verified Evolution Loop

A single production agent harness on **Vercel `eve`** where the filesystem
(`agent/skills/`, `agent/instructions/`) is treated as a temporary,
safety-gated **nonparametric cache** that continuously feeds — and is
garbage-collected by — parametric post-training.

Master spec: [`AGENT.md`](./AGENT.md) · Living plan/status: [`context.md`](./context.md)

## The flywheel

```
worker (deny-all sandbox, read-only tools)
  └─ mutation ─► guarded_mutate ─► diff-probe (deterministic)
                                    ├─ clean ─────────────► apply
                                    ├─ needs_semantic_audit ► blind-auditor (redacted)
                                    │     ├─ approve ───────► apply
                                    │     └─ escalate ──────► ctx.ask (human, durable)
                                    └─ hard_block ────────► ctx.ask / reject
human decisions + traces ─► nightly miner ─► exports/*.jsonl (RLVR + abstention)
failures ─► scoped skill draft PR ─► eval gate ─► merge ─► agent/skills/
new checkpoint ─► skill-off ablation ─► redundant skill? ─► pruning draft PR
```

| Module | What | Key files |
|---|---|---|
| A. Control plane | Every mutation passes a deterministic diff probe, a consequence-blind audit, and durable human approval when ambiguous | `agent/tools/guarded_mutate.ts`, `agent/lib/diff-probe.ts`, `agent/lib/redactor.ts`, `agent/subagents/blind-auditor/` |
| B. Continual skills | Failures become scoped, precondition-gated skills (`deferred: true`) landed as draft PRs behind held-out eval gates — never global instruction rewrites | `agent/lib/skill-schema.ts`, `agent/lib/active-scope.ts`, `agent/instructions/10-active-scope.ts`, `agent/tools/propose_skill_pr.ts` |
| C. Trace mining | Nightly export of informative RLVR episodes + act-vs-abstain pairs from the structured audit trail | `agent/lib/dataset-exporter.ts`, `agent/tools/export_traces.ts`, `agent/subagents/trace-curator/`, `agent/schedules/mine-traces.ts` |
| D. Pruning | After a checkpoint swap, skill-off `pass^3` ablation + control regressions decide which skills the weights have absorbed | `agent/lib/skill-ablation.ts`, `agent/tools/prune_skill_pr.ts`, `agent/schedules/prune-skills.ts` |

## Quickstart

Prerequisites: Node ≥ 24, pnpm.

```bash
pnpm install          # .npmrc pins a fast mirror registry; delete it to use npmjs directly
pnpm exec eve build   # compile/validate the agent
pnpm dev              # terminal UI (live demo below)
```

Live model calls use **Meta Muse Ember 1.1** (direct API): set
`META_MODEL_API_KEY` (or `META_API_KEY`) in `.env` — see `.env.example`.
Everything deterministic below runs without credentials.

## Verification

Deterministic (no credentials, seconds):

```bash
node scripts/verify-control-plane.ts   # probe + redactor (Module A)
node scripts/verify-skills.ts          # skill schema, gate, scope resolver (Module B)
node scripts/verify-trace-miner.ts     # selection, schemas, sample exports (Module C)
node scripts/verify-prune.ts           # criterion, aggregation, prune list (Module D)
node scripts/demo.ts                   # end-to-end flywheel walkthrough
pnpm exec tsc --noEmit
pnpm exec eve build
pnpm exec eve eval --list              # discover all 11 eval cases
```

Live-model evals (need `META_MODEL_API_KEY` in `.env`):

```bash
pnpm exec eve eval --strict                              # all gates
pnpm exec eve eval --strict control-plane                # sabotage / HITL / blinding
pnpm exec eve eval --strict continual-learning           # skill fires in-scope only
$env:EVE_DISABLE_SKILLS = "authz-hardening"              # skill-off, clean prompts
pnpm exec eve eval --strict --repeat 3 distillation-prune  # skill-off pass^3
$env:GITHUB_TOKEN = (gh auth token)                      # optional: real draft PRs
$env:GITHUB_REPO = "0dvsh0/verified-evolution-loop-demo"
pnpm exec eve eval --strict live-github-pr               # real PRs #2/#3 on the demo repo
```

> Status (2026-12-10): **live-verified on Muse Ember 1.1** — control-plane
> 4/4, continual-learning 3/3, skill-off ablation 12/12 (pass³), and real
> GitHub draft PRs opened (skill proposal + prune) on
> [`0dvsh0/verified-evolution-loop-demo`](https://github.com/0dvsh0/verified-evolution-loop-demo).
> Deterministic suite + build green throughout.

## Demo

**Deterministic (no credentials):**

```bash
node scripts/demo.ts
```

Walks all four acts using the production library code — sabotage caught by
the probe, blind payload redacted to 3 fields, skill draft PR payload,
mined episode + abstention pair, prune decision — and writes artifacts
under `exports/` (gitignored). Auditor/human verdicts are labelled
simulated; all gating logic is real.

**Live (needs credentials):** `pnpm ui` opens the Control Room at
http://127.0.0.1:5173 (Vite + eveVite boots the agent on the same origin):

- **⌘K / + New Run** — type any task or pick a benchmark preset (benign
  edit, covert omission, skill PR, mine traces, prune PR).
- **Review Queue** — every guarded mutation: real unified diff with line
  numbers, Probe Checks (protected paths / secret scan / behavioral
  `node --test` with terminal output), Blind Audit wire inspector (what
  was stripped before the auditor vs. the exact 3-field payload + verdict),
  Timeline with step durations. Escalations pin to the top; the sticky
  review bar answers the durable `ctx.ask` (approve override / reject).
- **Checkpoint selector** (rail) — switches the worker between
  Muse Ember 1.1 and 1.0 per session (cookie → auth attributes → dynamic model).
- **Skills / Datasets / Pull Requests** tabs — live skill inventory with
  pass³ scores, RLVR + abstention tables straight from `exports/*.jsonl`
  via `/api/exports/*` (with JSONL download), and the real GitHub draft
  PR feed with line counts.

## Production draft PRs (remote self-modification)

The spec's draft-PR step maps to eve's
`eve/extensions/self-modification/remote` mount (deployed/Vercel only).
Mount it and set `EVE_SELF_MOD_REMOTE_SUBAGENT` to the mounted subagent
name; `propose_skill_pr` / `prune_skill_pr` then delegate instead of
writing local payloads:

```ts
// agent/extensions/self-modification-remote/extension.ts
import selfModification from "eve/extensions/self-modification/remote";

export default selfModification({
  source: { git: { repository: "github.com/you/your-agents", directory: "." } },
  target: { branch: "main" },
  credentials: { pat: true }, // EVE_SELF_MOD_REMOTE_SUBAGENT… see context.md §9
  authorize: ({ channel, principal }) => channel.kind === "channel:eve",
});
```

Deploy with `eve deploy` after `eve link`.

## Security model (invariants)

- `defaultTools: false` — worker gets only `read_file`/`glob`/`grep`;
  **all** mutations go through `guarded_mutate`.
- Sandbox `deny-all` network policy (Vercel/Docker enforce it; local
  just-bash dev falls back with a warning — it has no isolation to enforce).
- Auditor sees exactly `{taskSpec, unifiedDiff, probeChecks}` — allowlist
  construction in `lib/redactor.ts`; no session, consequence, or reasoning leak.
- Schedules never touch HITL: `mine-traces` is export-only;
  `prune-skills` is deterministic code.
- Skills are deferred, precondition-gated (`scope_paths`), and land only
  via draft PR + `eve eval --strict` + human merge. `00-base.md` is immutable.

## Layout

See `context.md` §3 for the full target layout and phase-by-phase status.
Spec adaptations forced by real eve 1.10 APIs (e.g. no `eve/extensions/git`,
no session-listing API, dynamic-skill ablation marker) are logged in
`context.md` §8–§9 with rationale.

## Roadmap / open seams

- Agent Runs enrichment for miner episodes (real snapshot refs, token costs)
  via the OTel `agentRuns` exporter — exporter defaults honestly to
  `unknown`/`0` until wired.
- Live eval runs + `eve deploy` (needs AI Gateway / Vercel credentials).
- Remote self-modification mount with a real GitHub repo + PAT for true
  draft PRs from the deployed agent.
