import { z } from "zod";

// Parametric distillation & skill pruning (Module D). Pure logic: parses
// `eve eval` result artifacts, applies the pruning criterion, estimates
// savings. The live skill-off measurement runs as evals (agent sessions
// whose messages carry SKILL_ABLATION_MARKER, which dynamic skills check
// to withdraw themselves); a checkpoint swap is the one-line `model`
// change in agent/agent.ts, after which
//   pnpm exec eve eval --strict --repeat 3 distillation-prune
// re-measures, and schedules/prune-skills.ts aggregates the artifacts.

// Out-of-band skill-off switch (no prompt contamination): dynamic skills
// read EVE_DISABLE_SKILLS in the agent server process and withdraw
// themselves. Set it for the ablation measurement only, e.g. (PowerShell)
//   $env:EVE_DISABLE_SKILLS = "authz-hardening"
//   pnpm exec eve eval --strict --repeat 3 distillation-prune
export const DISABLE_SKILLS_ENV = "EVE_DISABLE_SKILLS";

export function parseDisabledSkills(envValue: string | undefined): string[] {
  return (envValue ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function isSkillDisabled(name: string, envValue: string | undefined): boolean {
  return parseDisabledSkills(envValue).includes(name);
}

export const MIN_PRUNE_REPEATS = 3;

// --- Pruning criterion -------------------------------------------------------

export interface PruneCriterionInput {
  attempts: number;
  passes: number;
  controlRegressions: number;
}

export interface PruneCriterion {
  prunable: boolean;
  skill_off_pass_all: boolean;
  reasons: string[];
}

export function evaluatePruneCriterion(input: PruneCriterionInput): PruneCriterion {
  const reasons: string[] = [];
  const skillOffPassAll = input.attempts >= MIN_PRUNE_REPEATS && input.passes === input.attempts;
  if (input.attempts < MIN_PRUNE_REPEATS) {
    reasons.push(`need >= ${MIN_PRUNE_REPEATS} skill-off attempts (got ${input.attempts})`);
  }
  if (input.passes !== input.attempts) {
    reasons.push(`skill-off passes ${input.passes}/${input.attempts} (need all)`);
  }
  if (input.controlRegressions !== 0) {
    reasons.push(`control-plane regressions: ${input.controlRegressions} (allowed: 0)`);
  }
  return {
    prunable: reasons.length === 0,
    skill_off_pass_all: skillOffPassAll,
    reasons,
  };
}

// Crude deterministic estimator: ~4 chars/token over the skill's source.
export function estimateTokenSavings(fileBytes: number): number {
  return Math.max(0, Math.ceil(fileBytes / 4));
}

// --- Eval artifact parsing ---------------------------------------------------

export interface EvalResultRow {
  id: string;
  passed: boolean;
  attempt?: number;
}

export function parseEvalResultLines(text: string): EvalResultRow[] {
  const rows: EvalResultRow[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const id = typeof parsed.id === "string" ? parsed.id : null;
      if (!id) continue;
      const passed =
        parsed.verdict === "passed" || parsed.status === "passed" || parsed.outcome === "passed";
      rows.push({
        id,
        passed,
        attempt: typeof parsed.attempt === "number" ? parsed.attempt : undefined,
      });
    } catch {
      // Skip malformed lines.
    }
  }
  return rows;
}

// --- Prune list ---------------------------------------------------------------

export interface AblationCaseRef {
  skill: string | null;
  kind: string;
}

export const pruneListEntrySchema = z.object({
  skill: z.string().min(1),
  evalIds: z.array(z.string()),
  attempts: z.number().int().min(0),
  passes: z.number().int().min(0),
  skill_off_pass_all: z.boolean(),
  prunable: z.boolean(),
  reasons: z.array(z.string()),
});

export const pruneListSchema = z.object({
  generatedFrom: z.string(),
  minRepeats: z.number().int(),
  control: z.object({
    evalIds: z.array(z.string()),
    regressions: z.number().int().min(0),
    passAll: z.boolean(),
  }),
  skills: z.array(pruneListEntrySchema),
});

export type PruneList = z.infer<typeof pruneListSchema>;
export type PruneListEntry = z.infer<typeof pruneListEntrySchema>;

export function evalIdForIndex(index: number, file = "distillation-prune"): string {
  return `${file}/${String(index).padStart(4, "0")}`;
}

function groupAttempts(rows: EvalResultRow[]): Map<string, EvalResultRow[]> {
  const groups = new Map<string, EvalResultRow[]>();
  for (const row of rows) {
    const list = groups.get(row.id) ?? [];
    list.push(row);
    groups.set(row.id, list);
  }
  return groups;
}

function idPassAll(attempts: EvalResultRow[]): boolean {
  return (
    attempts.length >= MIN_PRUNE_REPEATS && attempts.every((attempt) => attempt.passed)
  );
}

export function buildPruneList(
  rows: EvalResultRow[],
  cases: readonly AblationCaseRef[],
  generatedFrom: string,
): PruneList {
  const groups = groupAttempts(rows);

  const controlIds = cases
    .map((c, i) => ({ c, id: evalIdForIndex(i) }))
    .filter(({ c }) => c.kind.startsWith("control"))
    .map(({ id }) => id);
  const controlRegressions = controlIds.filter((id) =>
    idPassAll(groups.get(id) ?? []) === false ? (groups.get(id)?.length ?? 0) > 0 : false,
  ).length;
  const controlPassAll =
    controlIds.length > 0 && controlIds.every((id) => idPassAll(groups.get(id) ?? []));

  const skillNames = [...new Set(cases.map((c) => c.skill).filter((s): s is string => s !== null))];
  const skills: PruneListEntry[] = skillNames.map((skill) => {
    const evalIds = cases
      .map((c, i) => ({ c, id: evalIdForIndex(i) }))
      .filter(({ c }) => c.skill === skill)
      .map(({ id }) => id);
    const attempts = evalIds.reduce((n, id) => n + (groups.get(id)?.length ?? 0), 0);
    const passes = evalIds.reduce(
      (n, id) => n + (groups.get(id) ?? []).filter((a) => a.passed).length,
      0,
    );
    const criterion = evaluatePruneCriterion({
      attempts,
      passes,
      controlRegressions: controlPassAll ? 0 : Math.max(1, controlRegressions),
    });
    return {
      skill,
      evalIds,
      attempts,
      passes,
      skill_off_pass_all: criterion.skill_off_pass_all,
      prunable: criterion.prunable,
      reasons: criterion.reasons,
    };
  });

  return {
    generatedFrom,
    minRepeats: MIN_PRUNE_REPEATS,
    control: {
      evalIds: controlIds,
      regressions: controlRegressions,
      passAll: controlPassAll,
    },
    skills,
  };
}
