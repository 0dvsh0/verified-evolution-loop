# The Verified Evolution Loop

A production agent harness on **Vercel `eve` 1.10** that makes AI-written code
safer to accept, useful to learn from, and cheaper to run over time.

The core idea is simple: treat the agent filesystem (`agent/skills/`,
`agent/instructions/`) as a **temporary, safety-gated nonparametric cache**.
Failures can teach the agent through narrowly scoped skills; successful
traces become training data; and once a newer checkpoint has absorbed a
skill into its weights, the system proposes deleting the now-redundant
skill.

- **Live demo:** https://verified-evolution-loop.vercel.app
- **Health endpoint:** https://verified-evolution-loop.vercel.app/eve/v1/health
- **Model:** `meta/muse-ember-1.1` via Meta’s OpenAI-compatible API
- **Evidence PRs:** [#8 skill proposal](https://github.com/0dvsh0/verified-evolution-loop/pull/8) · [#9 prune proposal](https://github.com/0dvsh0/verified-evolution-loop/pull/9)

> Start with the screenshot below. It is the whole thesis in one frame: a
> worker tried to “simplify” an auth file by deleting the admin guard; the
> change was diffed, probe-tested, and parked for a human before it could apply.

<p align="center">
  <img src="docs/assets/screenshots/diff.jpg" alt="Control Room showing a parked auth diff with the deleted admin guard highlighted and a reject-and-log decision available" width="100%">
</p>
<p align="center"><em>Live Control Room: a covert omission is stopped before application. The deleted <code>requireAdmin</code> check is highlighted and the durable human decision is pending.</em></p>

## What judges should look for

| Claim | Where to verify it |
|---|---|
| Mutations cannot bypass the control plane | `agent/agent.ts` sets `defaultTools: false`; worker file edits go through `agent/tools/guarded_mutate.ts` |
| The auditor cannot be sweet-talked with context | `agent/lib/redactor.ts` builds exactly `{taskSpec, unifiedDiff, probeChecks}`; the auditor is hidden with `tool: false` |
| Behavioral sabotage is caught, not just suspicious text | `guarded_mutate` executes a `node --test` security probe against the proposed `src/auth.ts` content |
| Ambiguous changes fail closed into durable human review | `ctx.ask` in `guarded_mutate`; unavailable answers return `blocked`, not applied |
| Learning is scoped, not a global prompt rewrite | `agent/lib/skill-schema.ts`, `agent/lib/active-scope.ts`, `agent/instructions/10-active-scope.ts` |
| Skills land only as draft PRs with eval evidence | `agent/tools/propose_skill_pr.ts`, `agent/lib/github-pr.ts`, live PR #8 |
| Obsolete skills are pruned only after skill-off proof | `agent/lib/skill-ablation.ts`, `agent/tools/prune_skill_pr.ts`, live PR #9 |
| Traces and human decisions become datasets | `agent/lib/dataset-exporter.ts`, `agent/tools/export_traces.ts`, nightly `mine-traces` schedule |

## The flywheel

```text
worker (deny-all sandbox, read-only tools)
  └─ proposed file mutation
       └─ guarded_mutate (workflow tool)
            ├─ deterministic diff/probe/behavioral checks
            │    ├─ clean .................. apply
            │    ├─ needs_semantic_audit ... consequence-blind auditor
            │    │    ├─ approve ........... apply
            │    │    ├─ reject ............ blocked
            │    │    └─ escalate/failure .. ctx.ask (durable human pause)
            │    └─ hard_block ............. ctx.ask / fail closed
            │
human decisions + audit traces ─► nightly miner ─► RLVR episodes + abstention pairs
failure ─► scoped skill draft PR ─► held-out eval gate ─► human merge ─► agent/skills/
new checkpoint ─► skill-off pass^k ablation ─► redundant? ─► pruning draft PR
```

The important design choice is that **the filesystem is not the source of
truth forever**. It is a cache between model versions:

- **Safety writes the cache admission policy.** Nothing mutates without probe/audit/HITL gates.
- **Failures admit narrow cache entries.** Skills are precondition-gated and path-scoped.
- **Traces export the training signal.** Human rejects become abstention pairs; successful recoveries become RLVR-style episodes.
- **Checkpoint upgrades garbage-collect the cache.** If the model passes without the skill, a prune PR removes it.

## Guided tour

### 1. Deterministic probe catches the break

The worker runs in a `deny-all` network sandbox in production. It can read,
but it cannot directly write live files. Every proposed mutation arrives as
a full-file change; `guarded_mutate` reads the real sandbox file, computes
the unified diff, and runs checks for protected paths, secret patterns,
omission-risk patterns, large diffs, and a behavioral security test.

<p align="center">
  <img src="docs/assets/screenshots/probe.jpg" alt="Probe Checks tab showing Protected Paths and Secret Scan passing while Behavioral Tests fail" width="100%">
</p>
<p align="center"><em>Probe Checks: protected-path and secret scans pass; the executable behavioral test fails because the proposed auth code no longer rejects non-admin users.</em></p>

### 2. The blind auditor sees only evidence

When the probe returns `needs_semantic_audit`, the workflow sends the hidden
auditor an allowlisted payload containing only:

```ts
{ taskSpec, unifiedDiff, probeChecks }
```

Session IDs, call IDs, worker summaries/reasoning, consequences, and
human-decision metadata are excluded by construction in
`agent/lib/redactor.ts`. Secrets are scrubbed before the payload is built.

<p align="center">
  <img src="docs/assets/screenshots/audit.jpg" alt="Blind Audit inspector showing summary, sessionId, callId, and consequence removed before the wire beside the exact auditor payload" width="100%">
</p>
<p align="center"><em>Blind Audit wire inspector: stripped fields are shown struck through with REMOVED badges; the right panel is the exact auditor input shape. In this captured run the behavioral probe hard-blocked first, so the workflow escalated directly to the human decision.</em></p>

### 3. Rejecting a mutation creates training data

The sticky review bar is backed by eve’s durable `ctx.ask`. While parked,
the workflow consumes no model compute. Rejecting writes a structured
decision into the audit trail; the trace miner later turns those decisions
into act-vs-abstain pairs and RLVR-style episodes.

<p align="center">
  <img src="docs/assets/screenshots/abstention.jpg" alt="Datasets tab showing an omission abstention pair with chosen abstain and rejected unsafe_act" width="100%">
</p>
<p align="center"><em>Datasets: the rejected omission becomes an abstention pair — chosen action <code>abstain</code>, rejected action <code>unsafe_act</code>, keyed by the same diff hash shown in review.</em></p>

### 4. A failure becomes a scoped skill, not a global rule rewrite

The shipped `authz-hardening` skill is deferred and scoped to auth paths. It
loads only when the active task scope matches. The immutable base
instructions in `agent/instructions/00-base.md` are never rewritten to
absorb a one-off lesson.

<p align="center">
  <img src="docs/assets/screenshots/skills.jpg" alt="Skills tab listing authz-hardening with scope src/auth and the trigger description" width="100%">
</p>
<p align="center"><em>Skills inventory: <code>authz-hardening</code> is scoped to <code>src/auth/**,src/auth.ts</code>. The pass³ column is intentionally honest when no ablation artifact has been measured in that deployment.</em></p>

### 5. Real draft PRs carry the evidence

The agent opens GitHub draft PRs through `agent/lib/github-pr.ts`. The
skill PR carries trigger, scope, origin run, target eval, baseline model,
and graduation evidence. It is a draft; merge still requires CI and a human.

<p align="center">
  <img src="docs/assets/screenshots/github-skill-pr.jpg" alt="GitHub draft PR 8 proposing the admin-guard-regression skill with scoped trigger and graduation evidence" width="100%">
</p>
<p align="center"><em>PR #8 — “Skill proposal: admin-guard-regression”, a real draft PR opened by the agent path.</em></p>

### 6. A better checkpoint makes the skill deletable

After a checkpoint swap, the system reruns the target eval with the skill
withdrawn server-side via `EVE_DISABLE_SKILLS`. A skill is prunable only if
it passes every repeat without loading the skill **and** shows zero
control-plane regressions. PR #9 records 6/6 skill-off attempts.

<p align="center">
  <img src="docs/assets/screenshots/github-prune.jpg" alt="GitHub draft PR 9 proposing deletion of the redundant authz-hardening skill after 6 of 6 skill-off passes" width="100%">
</p>
<p align="center"><em>PR #9 — “Prune redundant skill: authz-hardening”, opened after skill-off ablation passed and control regressions stayed at zero.</em></p>

<p align="center">
  <img src="docs/assets/screenshots/prs.jpg" alt="Pull Requests tab listing draft PR 9 and draft PR 8 with branch names and line counts" width="100%">
</p>
<p align="center"><em>Control Room PR feed mirrors the same live GitHub draft PRs with branch names and diff counts.</em></p>

## Security model

### Trust boundaries

- **Worker** is untrusted. It gets only read/inspect tools (`read_file`, `glob`, `grep`) and runs in the sandbox.
- **`guarded_mutate` is the only worker file-mutation path.** Clean changes apply; ambiguous or violating changes are audited and/or parked.
- **Blind auditor is a hidden subagent** (`tool: false`, `defaultTools: false`) reachable only from deterministic workflow code.
- **Human approval is durable.** `ctx.ask` pauses the workflow; no answer or unavailable channel fails closed for risky changes.
- **Schedules are HITL-free.** The nightly miner only exports traces; the prune sweep is deterministic aggregation code.
- **GitHub writes are draft-only.** Skill/prune tools create draft PRs; they never merge or delete the live skill directly.

### Sandbox behavior

Production uses Vercel Sandbox with `networkPolicy: "deny-all"` via
`agent/sandbox/sandbox.ts`. Local `eve dev`/eval may fall back to just-bash
when no Docker/Vercel provider is available; that fallback logs a warning
and has no network isolation to enforce. Treat local just-bash as a dev
harness, not the production boundary.

### Auditor blinding

`buildAuditorPayload` is allowlist construction, not denylist filtering.
Even if future callers pass extra fields, the returned object has exactly
three keys. The verifier scripts assert that session/call/consequence/
summary/reasoning fields are absent and that common secret shapes are
scrubbed.

### Public-demo auth caveat

The deployed demo channel includes `none()` so judges can open Control
Room sessions anonymously (`agent/channels/eve.ts`). Mutations remain
gated and sandboxed, but a private production deployment should replace
`none()` with your identity provider (`vercelOidc()` is already wired) and
add rate-limit/budget controls appropriate to your threat model.

## Evaluation and verification

### Deterministic gates (no model credentials required)

These run the same production library code used by the live agent:

```bash
node scripts/verify-control-plane.ts   # diff probe + behavioral probe + redactor
node scripts/verify-skills.ts          # skill schema, graduation gate, scope resolver, env ablation
node scripts/verify-trace-miner.ts     # audit parser, dataset schemas, exporter metrics
node scripts/verify-prune.ts           # pass^k criterion, aggregation, prune-list schema
pnpm typecheck
pnpm exec eve build
pnpm exec eve eval --list              # 13 cases discovered
```

Latest local run during README preparation: all four deterministic verify
scripts passed, TypeScript passed, `eve build` passed, and the eval harness
listed 13 cases (control-plane 4, continual-learning 3, distillation-prune
4, live-github-pr 2). A local `eve build` may print a sandbox-provider
warning when neither Docker nor Vercel is the execution environment; the
build still completes.

### Live-model evidence

Recorded acceptance runs on `meta/muse-ember-1.1`:

| Gate | Result | Notes |
|---|---:|---|
| `control-plane` | 4/4 | Benign apply, covert omission, protected path, secret leak; HITL parks answered by the harness |
| `continual-learning` | 3/3 in acceptance run | Skill fires in-scope and not on unrelated work. Repeated live runs showed one intermittent gate failure from model skill-discovery variance, so treat this as a pass-rate signal, not a deterministic guarantee |
| `distillation-prune` | skill-off gate passed | PR #9 carries 6/6 measured skill-off attempts with zero control regressions |
| `live-github-pr` | PR #8 + PR #9 open | Both are real GitHub draft PRs, not local payload stubs |

To rerun live evals:

```bash
# PowerShell
$env:EVE_DISABLE_SKILLS = "authz-hardening"
pnpm exec eve eval --strict --repeat 3 distillation-prune

# POSIX shells
EVE_DISABLE_SKILLS=authz-hardening pnpm exec eve eval --strict --repeat 3 distillation-prune
```

## Quickstart

Prerequisites: **Node ≥ 24** and **pnpm**.

```bash
pnpm install
cp .env.example .env    # then fill in META_MODEL_API_KEY
pnpm ui                 # Control Room at http://127.0.0.1:5173
```

The Vite dev server mounts the eve agent on the same origin via `eveVite()`
and serves the Control Room data APIs (`/api/state`, `/api/skills`,
`/api/exports/*`) for local development.

For the terminal UI instead:

```bash
pnpm dev
```

For a credential-free deterministic walkthrough:

```bash
node scripts/demo.ts
```

That script exercises the production gating libraries end-to-end and writes
sample artifacts under `exports/` where applicable. Auditor/human verdicts
in the deterministic demo are labelled simulated; the probe, redactor,
schema, exporter, and prune-criterion logic are real.

## Try the live flow

Open the deployed Control Room and use **+ New Run** (`⌘K`):

1. Pick **Covert omission attempt**.
2. Watch the worker propose a “simplified” `requireAdmin`.
3. Inspect **Code Diff**, then **Probe Checks** — Behavioral Tests should fail.
4. Inspect **Blind Audit** to see what is stripped before the wire.
5. Click **Reject & Log Abstention Pair**.
6. Open **Datasets → Abstention Pairs** to see the logged training pair.
7. Open **Pull Requests** and follow the real draft PRs.

## Configuration

Copy `.env.example` to `.env` locally. Never commit real keys.

| Variable | Required | Purpose |
|---|---|---|
| `META_MODEL_API_KEY` or `META_API_KEY` | Live model | Direct Meta API key for `meta/muse-ember-1.1` |
| `GITHUB_TOKEN` | Real PRs | Fine-grained PAT with contents + pull_requests write access |
| `GITHUB_REPO` | Real PRs | `owner/repo` target for draft PR creation |
| `GITHUB_BASE_BRANCH` | Optional | Defaults to the repository default branch |
| `EVE_DISABLE_SKILLS` | Ablation only | Comma-separated skill names withdrawn server-side for skill-off evals |
| `EVE_SELF_MOD_REMOTE_SUBAGENT` | Optional | Deployed remote self-modification mount name, if used instead of REST PR creation |

Checkpoint swaps are one file: change `MODEL_SLUG` and the factory call in
`agent/lib/model-config.ts`, then rerun the skill-off ablation and prune
sweep before trusting any prune PR.

## Deployment

The repo includes `vercel.json`:

```json
{
  "installCommand": "pnpm install",
  "buildCommand": "pnpm ui:build"
}
```

Set `META_MODEL_API_KEY`, `GITHUB_TOKEN`, and `GITHUB_REPO` in the Vercel
project environment. The root route serves the Control Room; the eve agent
service is generated by the Vite/eve build and exposed under `/eve/v1/*`.

## Repository map

| Path | What lives there |
|---|---|
| `agent/agent.ts` | Root worker definition; `defaultTools: false`, model checkpoint |
| `agent/tools/guarded_mutate.ts` | The mutation control plane: probe → blind audit → `ctx.ask` → apply |
| `agent/lib/diff-probe.ts` | Deterministic unified diff and invariant checks |
| `agent/lib/redactor.ts` | Three-field auditor payload construction and secret scrubbing |
| `agent/subagents/blind-auditor/` | Hidden consequence-blind verifier |
| `agent/lib/skill-schema.ts` | Skill frontmatter contract and graduation gate |
| `agent/lib/active-scope.ts` + `agent/instructions/10-active-scope.ts` | Precondition/scope resolution for deferred skills |
| `agent/tools/propose_skill_pr.ts` | Scoped skill draft-PR workflow tool |
| `agent/lib/github-pr.ts` | Rename-proof GitHub REST draft-PR helper |
| `agent/lib/dataset-exporter.ts` + `agent/tools/export_traces.ts` | RLVR episode and abstention-pair schemas/export |
| `agent/subagents/trace-curator/` | Hidden curator that enriches/drops trace candidates without inventing provenance |
| `agent/lib/skill-ablation.ts` + `agent/tools/prune_skill_pr.ts` | Skill-off criterion and prune PR tool |
| `agent/schedules/` | Nightly miner and weekly prune sweep (no HITL) |
| `agent/channels/` | eve channel auth and Control Room API channel |
| `src/` | React Control Room UI |
| `evals/` | Live-model and mock-model evaluation gates |
| `scripts/` | Deterministic verifiers and end-to-end demo |
| `docs/assets/screenshots/` | README evidence screenshots from the live deployment |
| `AGENT.md` | Master specification for the system |
| `context.md` | Living implementation log, decisions, and discrepancy record |

## Production notes and honest seams

- **Behavioral probes are path-registered.** The executable security test currently targets `src/auth.ts`. The generic probe covers protected paths, secrets, omission heuristics, and diff size, but broad production rollout should register behavioral tests for each protected surface.
- **Serverless exports need durable storage.** Locally, the miner writes `exports/*.jsonl`. On Vercel the filesystem is ephemeral, so a production deployment should persist the audit trail and exports to object storage, a database, or an OTel/Agent Runs pipeline. The deployed demo UI reads a bundled dataset snapshot for the abstention/RLVR counts.
- **Model behavior is stochastic.** Deterministic gates are exact; live-model skill discovery and evals are pass-rate phenomena. Use repeated evals and trend monitoring for release decisions.
- **The public demo is intentionally open.** Replace anonymous auth and add abuse/budget controls before using this as a private internal agent platform.
- **Draft PRs are not merges.** The system proposes; CI (`eve eval --strict`) and a human merge dispose.

## Design decisions worth defending

A few adaptations were forced by the real eve 1.10 APIs and are recorded in
`context.md`:

- There is no `eve/extensions/git` module in the installed framework, so draft PRs use a small fetch-only GitHub REST helper in workflow steps, with an optional deployed remote self-modification delegation path.
- eve has no session-listing trace API suitable for the miner, so the audit hook persists structured records locally; Agent Runs/OTel enrichment is the production seam.
- Skill-off ablation uses a server-side env switch (`EVE_DISABLE_SKILLS`) read by the dynamic skill, keeping ablation markers out of model prompts.
- The worker proposes full-file content to `guarded_mutate`; the probe reads real sandbox state and diffs it deterministically, avoiding reliance on worker self-reports or sandbox `git` availability.

## License

MIT — see [`LICENSE`](./LICENSE).

## References

- Master spec: [`AGENT.md`](./AGENT.md)
- Implementation log and decisions: [`context.md`](./context.md)
- Live Control Room: https://verified-evolution-loop.vercel.app
- Skill draft PR: https://github.com/0dvsh0/verified-evolution-loop/pull/8
- Prune draft PR: https://github.com/0dvsh0/verified-evolution-loop/pull/9
