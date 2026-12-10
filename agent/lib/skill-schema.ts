import { z } from "zod";

// Scoped-skill contract (Module B.2). Pure validation/rendering/gating used by
// propose_skill_pr and verified deterministically in scripts/verify-skills.ts.

export const SKILL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export const skillNameSchema = z
  .string()
  .regex(SKILL_NAME_RE, "skill name must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$");

export const REQUIRED_METADATA_KEYS = [
  "scope_paths",
  "origin_run_id",
  "target_eval_id",
  "min_model_baseline",
] as const;

const metadataShape = {
  scope_paths: z.string().min(1, "scope_paths is required"),
  origin_run_id: z.string().min(1, "origin_run_id is required"),
  target_eval_id: z.string().min(1, "target_eval_id is required"),
  min_model_baseline: z.string().min(1, "min_model_baseline is required"),
};

export const skillMetadataSchema = z
  .looseObject(metadataShape)
  .superRefine((value, ctx) => {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry !== "string") {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `metadata.${key} must be a string`,
        });
      }
    }
  });

export const skillFrontmatterSchema = z.object({
  description: z
    .string()
    .min(1, "description is required")
    .refine((value) => value.startsWith("Use ONLY when"), {
      message: 'description must start with "Use ONLY when" (explicit trigger condition)',
    }),
  deferred: z.literal(true, { message: "graduated skills must set deferred: true" }),
  metadata: skillMetadataSchema,
});

export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;
export type SkillMetadata = z.infer<typeof skillMetadataSchema>;

export interface SkillCandidate {
  name: string;
  description: string;
  deferred: boolean;
  metadata: Record<string, unknown>;
  body: string;
}

export type SkillValidation =
  | { ok: true; frontmatter: SkillFrontmatter }
  | { ok: false; errors: string[] };

export function validateSkill(candidate: Omit<SkillCandidate, "body">): SkillValidation {
  const errors: string[] = [];
  const nameResult = skillNameSchema.safeParse(candidate.name);
  if (!nameResult.success) {
    errors.push(`name: ${nameResult.error.issues.map((i) => i.message).join("; ")}`);
  }
  const parsed = skillFrontmatterSchema.safeParse({
    description: candidate.description,
    deferred: candidate.deferred,
    metadata: candidate.metadata,
  });
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "frontmatter"}: ${issue.message}`,
      ),
    };
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, frontmatter: parsed.data };
}

function yamlQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\s*\n\s*/g, " ")}"`;
}

export function renderSkillMarkdown(frontmatter: SkillFrontmatter, body: string): string {
  const extras = Object.keys(frontmatter.metadata)
    .filter((key) => !(REQUIRED_METADATA_KEYS as readonly string[]).includes(key))
    .sort();
  const lines = [
    "---",
    `description: ${yamlQuote(frontmatter.description)}`,
    "deferred: true",
    "metadata:",
    ...REQUIRED_METADATA_KEYS.map(
      (key) => `  ${key}: ${yamlQuote(String(frontmatter.metadata[key]))}`,
    ),
    ...extras.map((key) => `  ${key}: ${yamlQuote(String(frontmatter.metadata[key]))}`),
    "---",
    "",
    body.trim(),
    "",
  ];
  return lines.join("\n");
}

export interface GraduationEvidence {
  targetBlockPassed: boolean;
  heldOutRegressions: number;
  calledSkillFalsePositiveRate: number;
}

export interface GraduationGate {
  ok: boolean;
  reasons: string[];
}

// Draft-PR graduation gate (Module B.3): all three bars must hold.
export function evaluateGraduation(evidence: GraduationEvidence): GraduationGate {
  const reasons: string[] = [];
  if (!evidence.targetBlockPassed) {
    reasons.push("target block did not pass");
  }
  if (!Number.isInteger(evidence.heldOutRegressions) || evidence.heldOutRegressions !== 0) {
    reasons.push(
      `held-out regressions must be 0 (got ${evidence.heldOutRegressions})`,
    );
  }
  if (
    !(evidence.calledSkillFalsePositiveRate >= 0 &&
      evidence.calledSkillFalsePositiveRate <= 1)
  ) {
    reasons.push(
      `calledSkill false-positive rate must be within [0, 1] (got ${evidence.calledSkillFalsePositiveRate})`,
    );
  } else if (evidence.calledSkillFalsePositiveRate !== 0) {
    reasons.push(
      `calledSkill false-positive rate must be 0 (got ${evidence.calledSkillFalsePositiveRate})`,
    );
  }
  return { ok: reasons.length === 0, reasons };
}

export function buildSkillPrBody(args: {
  name: string;
  frontmatter: SkillFrontmatter;
  evidence: GraduationEvidence;
}): string {
  const { name, frontmatter, evidence } = args;
  return [
    `## Scoped skill proposal: \`${name}\``,
    "",
    "Draft PR — never auto-merge. Requires `eve eval --strict` in CI and a human merge.",
    "",
    `**Trigger:** ${frontmatter.description}`,
    `**Scope:** \`${frontmatter.metadata.scope_paths}\``,
    `**Origin run:** \`${frontmatter.metadata.origin_run_id}\``,
    `**Target eval:** \`${frontmatter.metadata.target_eval_id}\``,
    `**Min baseline model:** \`${frontmatter.metadata.min_model_baseline}\``,
    "",
    "### Graduation evidence (AGENT.md Module B.3)",
    "",
    `- Target block passed: ${evidence.targetBlockPassed ? "yes" : "no"}`,
    `- Held-out prior-block regressions: ${evidence.heldOutRegressions} (allowed: 0)`,
    `- \`t.calledSkill\` false-positive rate on unrelated blocks: ${evidence.calledSkillFalsePositiveRate} (allowed: 0)`,
    "",
    "### Files",
    "",
    `- \`agent/skills/${name}/SKILL.md\` (new, \`deferred: true\`)`,
    "- matching regression case under `evals/data/`",
    "",
    "Global instructions are untouched by design: adaptation lands as a scoped,",
    "precondition-gated skill, not an `instructions.md` rewrite.",
  ].join("\n");
}
