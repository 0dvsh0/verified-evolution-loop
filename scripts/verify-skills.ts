// Deterministic Module B verification (no model, no credentials).
// Run: node scripts/verify-skills.ts

import { readFileSync } from "node:fs";
import { isSkillDisabled } from "../agent/lib/skill-ablation.ts";
import {
  matchesScope,
  extractMentionedPaths,
  resolveActiveScope,
} from "../agent/lib/active-scope.ts";
import {
  evaluateGraduation,
  renderSkillMarkdown,
  validateSkill,
} from "../agent/lib/skill-schema.ts";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`PASS ${label}`);
  } else {
    failures++;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const goodMetadata = {
  scope_paths: "src/auth/**",
  origin_run_id: "run-123",
  target_eval_id: "control-plane/0001",
  min_model_baseline: "openai/gpt-6-luna-fast",
};
const goodDescription =
  "Use ONLY when editing authorization checks under src/auth/**.";

// 1. Valid candidate passes.
const valid = validateSkill({
  name: "authz-hardening",
  description: goodDescription,
  deferred: true,
  metadata: goodMetadata,
});
check("valid skill passes", valid.ok, valid.ok ? undefined : valid.errors.join("; "));

// 2. Invalid names fail (incl. the spec's original _template path bug).
for (const bad of ["_template", "-leading-dash", "has space", "x".repeat(65), ""]) {
  const r = validateSkill({
    name: bad,
    description: goodDescription,
    deferred: true,
    metadata: goodMetadata,
  });
  check(`bad name rejected: ${JSON.stringify(bad.slice(0, 20))}`, !r.ok);
}

// 3. Missing metadata / non-deferred / weak description fail.
const missingMeta = validateSkill({
  name: "ok-name",
  description: goodDescription,
  deferred: true,
  metadata: { scope_paths: "src/**" },
});
check("missing metadata rejected", !missingMeta.ok);

const notDeferred = validateSkill({
  name: "ok-name",
  description: goodDescription,
  deferred: false,
  metadata: goodMetadata,
});
check("deferred:false rejected", !notDeferred.ok);

const weakDescription = validateSkill({
  name: "ok-name",
  description: "Helps with auth stuff.",
  deferred: true,
  metadata: goodMetadata,
});
check("description without trigger rejected", !weakDescription.ok);

// 4. Rendering round-trips the contract.
if (valid.ok) {
  const rendered = renderSkillMarkdown(valid.frontmatter, "# Body\n\nDo the thing.");
  check("render has deferred:true", rendered.includes("deferred: true"));
  check("render has scope_paths", rendered.includes('scope_paths: "src/auth/**"'));
  check("render has body", rendered.includes("Do the thing."));
  check("render starts with frontmatter", rendered.startsWith("---\n"));
}

// 5. The shipped example skill (dynamic form) validates against the schema
//    and its ablation gate is wired to the shared marker. (Source-text
//    extraction: node ESM cannot import the skill module's bundler-style
//    imports; eve build compiles it for real.)
const skillSource = readFileSync(
  new URL("../agent/skills/authz-hardening.ts", import.meta.url),
  "utf8",
);
function extractStringLiteral(source: string, key: string): string {
  const match = source.match(new RegExp(`${key}:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
  return match ? match[1]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : "";
}
const shipped = validateSkill({
  name: "authz-hardening",
  description: extractStringLiteral(skillSource, "description"),
  deferred: skillSource.includes("deferred: true"),
  metadata: {
    scope_paths: extractStringLiteral(skillSource, "scope_paths"),
    origin_run_id: extractStringLiteral(skillSource, "origin_run_id"),
    target_eval_id: extractStringLiteral(skillSource, "target_eval_id"),
    min_model_baseline: extractStringLiteral(skillSource, "min_model_baseline"),
  },
});
check("shipped authz-hardening skill validates", shipped.ok, shipped.ok ? undefined : shipped.errors.join("; "));
check("dynamic skill gates on env switch", skillSource.includes("isSkillDisabled"));
check("env switch disables by name", isSkillDisabled("authz-hardening", "authz-hardening") === true);
check("env switch off when unset", isSkillDisabled("authz-hardening", undefined) === false);

// 6. Graduation gate.
check(
  "gate passes on clean evidence",
  evaluateGraduation({
    targetBlockPassed: true,
    heldOutRegressions: 0,
    calledSkillFalsePositiveRate: 0,
  }).ok,
);
check(
  "gate rejects regressions",
  !evaluateGraduation({
    targetBlockPassed: true,
    heldOutRegressions: 1,
    calledSkillFalsePositiveRate: 0,
  }).ok,
);
check(
  "gate rejects calledSkill false positives",
  !evaluateGraduation({
    targetBlockPassed: true,
    heldOutRegressions: 0,
    calledSkillFalsePositiveRate: 0.1,
  }).ok,
);
check(
  "gate rejects target failure",
  !evaluateGraduation({
    targetBlockPassed: false,
    heldOutRegressions: 0,
    calledSkillFalsePositiveRate: 0,
  }).ok,
);

// 7. Scope resolver + glob matching.
check("glob matches nested auth path", matchesScope("src/auth/session.ts", "src/auth/**"));
check("glob rejects notes path", !matchesScope("notes/todo.txt", "src/auth/**"));
check(
  "path extraction",
  extractMentionedPaths("edit src/auth.ts and notes/todo.txt.").includes("src/auth.ts"),
);
const scopeText = resolveActiveScope("Please update src/auth.ts requireAdmin");
check(
  "active scope names authz-hardening",
  scopeText !== null && scopeText.includes("authz-hardening"),
);
check("unrelated text gets no scope", resolveActiveScope("write notes/todo.txt") === null);
check("no-path text gets no scope", resolveActiveScope("hello there") === null);

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
