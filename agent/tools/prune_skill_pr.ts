import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import {
  estimateTokenSavings,
  evaluatePruneCriterion,
} from "../lib/skill-ablation";

// Module D.3: automated cleanup PR for a skill the new checkpoint no longer
// needs. Gate (in code, structured refusal otherwise): skill-off ablation
// passed ALL of >=3 repeats AND zero control-plane regressions
// (skill_off_pass_all === true). Deletion happens only inside a draft PR —
// via the deployed remote self-modification subagent when configured
// (EVE_SELF_MOD_REMOTE_SUBAGENT), else a local payload under
// exports/draft-prs/<name>-prune/. This tool never deletes files itself.

async function readRemoteConfigStep(): Promise<{ remoteSubagent: string }> {
  "use step";
  return { remoteSubagent: process.env.EVE_SELF_MOD_REMOTE_SUBAGENT ?? "" };
}

async function readSkillSizeStep(name: string): Promise<{ bytes: number }> {
  "use step";
  try {
    const { readdir, stat } = await import("node:fs/promises");
    const { join } = await import("node:path");
    let bytes = 0;
    const candidates = [
      join(process.cwd(), "agent", "skills", `${name}.ts`),
      join(process.cwd(), "agent", "skills", name),
    ];
    for (const candidate of candidates) {
      try {
        const info = await stat(candidate);
        if (info.isFile()) {
          bytes += info.size;
        } else if (info.isDirectory()) {
          for (const entry of await readdir(candidate)) {
            try {
              bytes += (await stat(join(candidate, entry))).size;
            } catch {
              // ignore unreadable entries
            }
          }
        }
      } catch {
        // candidate does not exist; try the next form
      }
    }
    return { bytes };
  } catch {
    return { bytes: 0 };
  }
}

function buildPrunePrBody(args: {
  name: string;
  attempts: number;
  passes: number;
  controlRegressions: number;
  tokensSaved: number;
}): string {
  return [
    `## Prune redundant skill: \`${args.name}\``,
    "",
    "Draft PR — never auto-merge. Requires `eve eval --strict` in CI and a human merge.",
    "",
    "The current checkpoint passes this skill's target eval **without loading",
    "the skill**, so the nonparametric cache entry is now redundant:",
    "",
    `- Skill-off ablation: ${args.passes}/${args.attempts} passed (pass^${args.attempts} = 1.0, minimum 3 repeats)`,
    `- Control-plane regressions: ${args.controlRegressions} (allowed: 0)`,
    `- Estimated prompt-token savings once pruned: ~${args.tokensSaved} tokens on auth-scope turns`,
    "",
    "### Changes",
    "",
    `- Delete \`agent/skills/${args.name}\` skill definition`,
    "- Remove its entry from `SCOPE_REGISTRY` in `agent/lib/active-scope.ts`",
    "- Keep the target eval: it now guards the parametric behavior directly",
    "",
    "If a later checkpoint regresses, restore the skill from git history —",
    "the eval stays as the tripwire either way.",
  ].join("\n");
}

export default defineWorkflowTool({
  description:
    "Propose pruning a graduated skill that the current checkpoint no longer needs. Requires skill-off ablation evidence (all of >=3 repeats passed, 0 control regressions); otherwise refuses with reasons. Opens only a draft PR (or local payload); never deletes directly and never merges.",
  inputSchema: z.object({
    skillName: z.string().min(1),
    skillOffAttempts: z.number().int().min(0),
    skillOffPasses: z.number().int().min(0),
    controlRegressions: z.number().int().min(0),
    tokensSavedEstimate: z.number().int().min(0).optional(),
  }),
  async execute(input, ctx) {
    "use workflow";
    const criterion = evaluatePruneCriterion({
      attempts: input.skillOffAttempts,
      passes: input.skillOffPasses,
      controlRegressions: input.controlRegressions,
    });
    if (!criterion.prunable) {
      return {
        outcome: "not_prunable",
        skill_off_pass_all: criterion.skill_off_pass_all,
        reasons: criterion.reasons,
      };
    }

    const measured = await readSkillSizeStep(input.skillName);
    const tokensSaved =
      input.tokensSavedEstimate ?? estimateTokenSavings(measured.bytes);
    const prBody = buildPrunePrBody({
      name: input.skillName,
      attempts: input.skillOffAttempts,
      passes: input.skillOffPasses,
      controlRegressions: input.controlRegressions,
      tokensSaved,
    });

    const { remoteSubagent } = await readRemoteConfigStep();
    if (remoteSubagent) {
      try {
        const response = await ctx.agent(remoteSubagent).send(
          [
            "Open a draft pull request (never merge) making exactly these changes:",
            `- Delete the skill definition for "${input.skillName}" under agent/skills/`,
            "- Remove its SCOPE_REGISTRY entry in agent/lib/active-scope.ts",
            "",
            "Use this PR description verbatim:",
            "",
            prBody,
          ].join("\n"),
          { signal: ctx.abortSignal },
        );
        const result = await response.result();
        if (result.status === "completed") {
          return {
            outcome: "draft_pr_opened",
            via: "self_modification_remote",
            skill_off_pass_all: true,
            tokensSaved,
            reply: result.reply ?? null,
            prBody,
          };
        }
      } catch {
        // Remote self-modification unavailable here; use the local fallback.
      }
    }

    return {
      outcome: "draft_pr_ready",
      via: "local_fallback",
      skill_off_pass_all: true,
      tokensSaved,
      skillBytesMeasured: measured.bytes,
      prBody,
    };
  },
});
