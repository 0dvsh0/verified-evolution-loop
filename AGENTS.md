# AGENTS.md — coding-agent entry point

- Master spec: `AGENT.md` (The Verified Evolution Loop on eve 1.0).
- Living status, phased plan, decisions, and discrepancies: `context.md`.
  Read it first; update it as you complete each phase.
- Authoritative framework docs: `node_modules/eve/docs/` (version-matched to
  the installed eve). Verify every API there before coding against it;
  eve.dev documents `main` and may be ahead.
- Hard rules live in `AGENT.md` §2 (deny-all sandbox, `defaultTools: false`,
  workflow-tool rules, hidden auditor subagents, no HITL on schedules).
- Gate before every phase boundary:
  `pnpm typecheck && pnpm exec eve build && pnpm exec eve eval --strict`
