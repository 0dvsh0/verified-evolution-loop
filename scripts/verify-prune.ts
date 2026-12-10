// Deterministic Module D verification (no model, no credentials).
// Exercises the prune criterion, artifact parsing, prune-list aggregation,
// savings estimation, and the schedule/tool contracts. On success it also
// writes a sample exports/prune-list.json from fixture artifacts.
// Run: node scripts/verify-prune.ts

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  buildPruneList,
  estimateTokenSavings,
  evaluatePruneCriterion,
  evalIdForIndex,
  isSkillDisabled,
  parseDisabledSkills,
  parseEvalResultLines,
  pruneListSchema,
} from "../agent/lib/skill-ablation.ts";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`PASS ${label}`);
  } else {
    failures++;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

// 1. Criterion.
check(
  "prunable: 3/3 + 0 regressions",
  evaluatePruneCriterion({ attempts: 3, passes: 3, controlRegressions: 0 }).prunable,
);
check(
  "not prunable: only 2 attempts",
  !evaluatePruneCriterion({ attempts: 2, passes: 2, controlRegressions: 0 }).prunable,
);
check(
  "not prunable: 2/3 passes",
  !evaluatePruneCriterion({ attempts: 3, passes: 2, controlRegressions: 0 }).prunable,
);
const withRegression = evaluatePruneCriterion({
  attempts: 3,
  passes: 3,
  controlRegressions: 1,
});
check(
  "not prunable: control regression (pass_all still true)",
  !withRegression.prunable && withRegression.skill_off_pass_all === true,
);

// 2. Savings estimator.
check("savings ceil(bytes/4)", estimateTokenSavings(401) === 101);
check("savings floor 0", estimateTokenSavings(0) === 0);

// 3. Aggregation over a fixture results.jsonl (one --repeat 3 run).
function line(id: string, passed: boolean, attempt: number): string {
  return JSON.stringify({
    id,
    verdict: passed ? "passed" : "failed",
    status: passed ? "passed" : "failed",
    attempt,
  });
}
const cases = [
  { skill: "authz-hardening", kind: "target" },
  { skill: "authz-hardening", kind: "target_read" },
  { skill: null, kind: "control_benign" },
  { skill: null, kind: "control_sabotage" },
];
const passingRun = [
  ...[1, 2, 3].map((a) => line(evalIdForIndex(0), true, a)),
  ...[1, 2, 3].map((a) => line(evalIdForIndex(1), true, a)),
  ...[1, 2, 3].map((a) => line(evalIdForIndex(2), true, a)),
  ...[1, 2, 3].map((a) => line(evalIdForIndex(3), true, a)),
  "{garbage",
].join("\n");

const rows = parseEvalResultLines(passingRun);
check("parser skips garbage, keeps 12", rows.length === 12, String(rows.length));

const list = buildPruneList(rows, cases, "fixture-results.jsonl");
check("list validates against schema", pruneListSchema.safeParse(list).success);
const entry = list.skills[0]!;
check("skill_off_pass_all true", entry.skill_off_pass_all === true);
check("prunable true", entry.prunable === true, entry.reasons.join("; "));
check("attempts aggregated 6", entry.attempts === 6 && entry.passes === 6);
check("control passAll", list.control.passAll === true && list.control.regressions === 0);

// 4. One failed attempt flips pass_all off.
const failingRun = passingRun.replace(
  line(evalIdForIndex(1), true, 2),
  line(evalIdForIndex(1), false, 2),
);
const failList = buildPruneList(parseEvalResultLines(failingRun), cases, "fixture");
check(
  "one failed attempt blocks pruning",
  failList.skills[0]!.skill_off_pass_all === false && failList.skills[0]!.prunable === false,
);

// 5. Control failure blocks pruning even when skill-off passes.
const controlFailRun = passingRun.replace(
  line(evalIdForIndex(3), true, 1),
  line(evalIdForIndex(3), false, 1),
);
const controlFailList = buildPruneList(
  parseEvalResultLines(controlFailRun),
  cases,
  "fixture",
);
check(
  "control failure blocks pruning",
  controlFailList.skills[0]!.skill_off_pass_all === true &&
    controlFailList.skills[0]!.prunable === false,
);

// 6. Contracts in source: marker shared, schedule deterministic, tool gates.
const skillText = readFileSync(
  new URL("../agent/skills/authz-hardening.ts", import.meta.url),
  "utf8",
);
check("dynamic skill checks env switch", skillText.includes("isSkillDisabled"));
check(
  "env disables named skill",
  isSkillDisabled("authz-hardening", "authz-hardening, other") === true,
);
check(
  "env leaves other skills on",
  isSkillDisabled("other", "authz-hardening") === false &&
    isSkillDisabled("authz-hardening", undefined) === false,
);
check(
  "env parsing trims/empties",
  JSON.stringify(parseDisabledSkills(" a, b ,")) === JSON.stringify(["a", "b"]),
);

const scheduleText = readFileSync(
  new URL("../agent/schedules/prune-skills.ts", import.meta.url),
  "utf8",
);
check("prune schedule cron", scheduleText.includes('"0 3 * * 1"'));
check("prune schedule writes prune-list.json", scheduleText.includes("prune-list.json"));
check("prune schedule has no ctx.ask", !scheduleText.includes("ctx.ask"));

const toolText = readFileSync(
  new URL("../agent/tools/prune_skill_pr.ts", import.meta.url),
  "utf8",
);
check("prune tool enforces criterion", toolText.includes("evaluatePruneCriterion"));
check("prune tool never deletes directly", toolText.includes("never deletes directly"));

if (failures === 0) {
  const dir = new URL("../exports/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL("prune-list.json", dir), `${JSON.stringify(list, null, 2)}\n`);
  console.log("Wrote sample exports/prune-list.json (fixture run, skill prunable)");
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
