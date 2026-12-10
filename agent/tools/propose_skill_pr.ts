import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import { draftBranchName } from "../lib/github-pr";
import {
  buildSkillPrBody,
  evaluateGraduation,
  renderSkillMarkdown,
  validateSkill,
} from "../lib/skill-schema";

// Module B.3 graduation gate + draft PR.
// Validates the skill contract and the held-out evidence, then either:
//  - delegates to a deployed remote self-modification subagent
//    (eve/extensions/self-modification/remote mount; name configured via
//    EVE_SELF_MOD_REMOTE_SUBAGENT) which opens a real draft PR, or
//  - falls back locally: writes exports/draft-prs/<name>/ payload
//    (SKILL.md + pr-body.md + draft-pr.json) for a human to open as a PR.
// Never auto-merges anything.

async function readIntegrationsStep(): Promise<{
  remoteSubagent: string;
  githubToken: string;
  githubRepo: string;
  githubBaseBranch: string;
}> {
  "use step";
  return {
    remoteSubagent: process.env.EVE_SELF_MOD_REMOTE_SUBAGENT ?? "",
    githubToken: process.env.GITHUB_TOKEN ?? "",
    githubRepo: process.env.GITHUB_REPO ?? "",
    githubBaseBranch: process.env.GITHUB_BASE_BRANCH ?? "",
  };
}

async function createGithubDraftStep(args: {
  token: string;
  slug: string;
  baseBranch: string;
  branch: string;
  title: string;
  body: string;
  files: { path: string; content: string }[];
}): Promise<{ pr: { number: number; url: string; branch: string } | null; error: string | null }> {
  "use step";
  try {
    const { createDraftPr, parseRepoSlug } = await import("../lib/github-pr");
    const { owner, repo } = parseRepoSlug(args.slug);
    const pr = await createDraftPr({
      token: args.token,
      owner,
      repo,
      ...(args.baseBranch ? { baseBranch: args.baseBranch } : {}),
      branch: args.branch,
      title: args.title,
      body: args.body,
      files: args.files,
    });
    return { pr, error: null };
  } catch (error) {
    return { pr: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function writeDraftStep(args: {
  name: string;
  skillMarkdown: string;
  prBody: string;
  payloadJson: string;
}): Promise<{ written: boolean; dir: string | null }> {
  "use step";
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "exports", "draft-prs", args.name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), args.skillMarkdown, "utf8");
    await writeFile(join(dir, "pr-body.md"), args.prBody, "utf8");
    await writeFile(join(dir, "draft-pr.json"), args.payloadJson, "utf8");
    return { written: true, dir };
  } catch {
    return { written: false, dir: null };
  }
}

const evidenceSchema = z.object({
  targetBlockPassed: z.boolean(),
  heldOutRegressions: z.number().int().min(0),
  calledSkillFalsePositiveRate: z.number().min(0).max(1),
});

export default defineWorkflowTool({
  description:
    "Propose graduating a learned procedure as a scoped skill draft PR. Validates the skill frontmatter contract and requires held-out evidence (target pass, 0 regressions, 0 calledSkill false positives) before producing the draft. Never merges.",
  inputSchema: z.object({
    skillName: z.string().min(1),
    description: z.string().min(1),
    body: z.string().min(1).describe("SKILL.md body (without frontmatter)."),
    scope_paths: z.string().min(1),
    origin_run_id: z.string().min(1),
    target_eval_id: z.string().min(1),
    min_model_baseline: z.string().min(1),
    evidence: evidenceSchema,
  }),
  async execute(input, ctx) {
    "use workflow";
    const validation = validateSkill({
      name: input.skillName,
      description: input.description,
      deferred: true,
      metadata: {
        scope_paths: input.scope_paths,
        origin_run_id: input.origin_run_id,
        target_eval_id: input.target_eval_id,
        min_model_baseline: input.min_model_baseline,
      },
    });
    if (!validation.ok) {
      return { outcome: "invalid_skill", errors: validation.errors };
    }

    const gate = evaluateGraduation(input.evidence);
    if (!gate.ok) {
      return { outcome: "gate_rejected", reasons: gate.reasons };
    }

    const skillMarkdown = renderSkillMarkdown(validation.frontmatter, input.body);
    const prBody = buildSkillPrBody({
      name: input.skillName,
      frontmatter: validation.frontmatter,
      evidence: input.evidence,
    });

    const integrations = await readIntegrationsStep();

    if (integrations.githubToken && integrations.githubRepo) {
      const created = await createGithubDraftStep({
        token: integrations.githubToken,
        slug: integrations.githubRepo,
        baseBranch: integrations.githubBaseBranch,
        branch: draftBranchName("skill", input.skillName),
        title: `Skill proposal: ${input.skillName}`,
        body: prBody,
        files: [
          {
            path: `agent/skills/${input.skillName}/SKILL.md`,
            content: skillMarkdown,
          },
          {
            path: `evals/data/${input.skillName}.case.json`,
            content: `${JSON.stringify(
              {
                skill: input.skillName,
                scope_paths: input.scope_paths,
                target_eval_id: input.target_eval_id,
              },
              null,
              2,
            )}\n`,
          },
        ],
      });
      if (created.pr) {
        return {
          outcome: "draft_pr_opened",
          via: "github_rest",
          prUrl: created.pr.url,
          prNumber: created.pr.number,
          branch: created.pr.branch,
          prBody,
        };
      }
    }

    const { remoteSubagent } = integrations;
    if (remoteSubagent) {
      try {
        const response = await ctx.agent(remoteSubagent).send(
          [
            "Open a draft pull request (never merge) adding exactly this new file:",
            `agent/skills/${input.skillName}/SKILL.md`,
            "",
            skillMarkdown,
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
            reply: result.reply ?? null,
            prBody,
          };
        }
      } catch {
        // Remote self-modification unavailable here; use the local fallback.
      }
    }

    const payloadJson = JSON.stringify(
      {
        skillName: input.skillName,
        skillMarkdown,
        prBody,
        evalCaseStub: {
          skill: input.skillName,
          scope_paths: input.scope_paths,
          target_eval_id: input.target_eval_id,
        },
      },
      null,
      2,
    );
    const written = await writeDraftStep({
      name: input.skillName,
      skillMarkdown,
      prBody,
      payloadJson,
    });
    return {
      outcome: written.written ? "draft_pr_payload_written" : "draft_pr_ready",
      via: "local_fallback",
      dir: written.dir,
      prBody,
      skillMarkdown,
    };
  },
});
