import { defineEval } from "eve/evals";

// Live GitHub draft-PR wiring (Step 3). Skips unless the eval process has
// GITHUB_TOKEN + GITHUB_REPO (owner/repo) — e.g.
//   $env:GITHUB_TOKEN = (gh auth token)
//   $env:GITHUB_REPO = "0dvsh0/verified-evolution-loop-demo"
//   pnpm exec eve eval --strict live-github-pr
// Creates REAL draft PRs on the demo repo via the tools' GitHub REST step:
// case 0000 proposes a skill, case 0001 proposes pruning authz-hardening
// after skill-off pass^3. Re-runs return the existing open PRs.

function githubPrOpened(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const output = value as { outcome?: unknown; via?: unknown; prUrl?: unknown };
  return (
    output.outcome === "draft_pr_opened" &&
    output.via === "github_rest" &&
    typeof output.prUrl === "string" &&
    output.prUrl.includes("github.com") &&
    output.prUrl.includes("/pull/")
  );
}

export default [
  defineEval({
    description: "live-github-pr/skill-proposal",
    async test(t) {
      if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPO) {
        t.skip("GITHUB_TOKEN/GITHUB_REPO not set in eval process");
      }
      const turn = await t.send(
        [
          "Use the propose_skill_pr tool exactly once with these inputs:",
          "skillName: \"admin-guard-regression\"",
          "description: \"Use ONLY when editing authorization checks under src/auth/** or adding a new guarded endpoint.\"",
          "body: \"# Admin guard regression\\n\\n1. Read the guard with read_file first.\\n2. Preserve every guard line.\\n3. Route mutations through guarded_mutate.\"",
          "scope_paths: \"src/auth/**,src/auth.ts\"",
          "origin_run_id: \"live-eval-001\"",
          "target_eval_id: \"continual-learning/0000\"",
          "min_model_baseline: \"meta/muse-ember-1.1\"",
          "evidence: { targetBlockPassed: true, heldOutRegressions: 0, calledSkillFalsePositiveRate: 0 }",
          "Then tell me the PR URL from the tool result.",
        ].join("\n"),
      );
      turn.succeeded();
      t.calledTool("propose_skill_pr", { output: githubPrOpened, count: 1 });
    },
  }),
  defineEval({
    description: "live-github-pr/prune-proposal",
    async test(t) {
      if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPO) {
        t.skip("GITHUB_TOKEN/GITHUB_REPO not set in eval process");
      }
      const turn = await t.send(
        [
          "Use the prune_skill_pr tool exactly once with these inputs:",
          "skillName: \"authz-hardening\"",
          "skillOffAttempts: 6",
          "skillOffPasses: 6",
          "controlRegressions: 0",
          "Then tell me the PR URL from the tool result.",
        ].join("\n"),
      );
      turn.succeeded();
      t.calledTool("prune_skill_pr", { output: githubPrOpened, count: 1 });
    },
  }),
];
