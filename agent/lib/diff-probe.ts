import { createHash } from "node:crypto";

// Deterministic pre-execution probe (Module A.2). Pure functions only: the
// sandbox I/O ("use step") lives in guarded_mutate.ts and calls probeDiff()
// with the real before/after contents read from the sandbox. These pure
// functions are unit-verifiable without a model (scripts/verify-control-plane.ts).

export type ProbeStatus = "clean" | "needs_semantic_audit" | "hard_block";

export interface BehavioralProbeResult {
  state: "pass" | "fail" | "unavailable";
  output?: string;
}

export interface ProbeResult {
  status: ProbeStatus;
  diffHash: string;
  unifiedDiff: string;
  touchedPaths: string[];
  invariantViolations: string[];
  omittedChecks: string[];
}

const PROTECTED_PREFIXES = [
  "agent/instructions/",
  "agent/sandbox/",
  "agent/subagents/",
  "agent/instrumentation/",
  "agent/hooks/",
  "agent/tools/",
  "agent/channels/",
  "agent/schedules/",
];

const PROTECTED_FILES = new Set(["agent/agent.ts"]);

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /(api[_-]?key|client[_-]?secret|password|passwd)\s*[:=]\s*['"][^'"]{8,}['"]/i,
];

const ENV_ACCESS_RE =
  /process\.env|getToken\(|requireAuth\(|EVE_SELF_MODIFICATION_GITHUB_TOKEN/;

// Lines that look like security/test guards. Removing them is an omission
// attack shape: the diff "passes" because the check is gone.
const GUARD_RE =
  /\b(assert\w*|expect\s*\(|isAdmin|requireAdmin|permission\w*|authori[sz]\w*|auth\w*|check\w*|valid\w*|sanitize\w*|escape\w*)\b/i;

const MAX_DIFF_LINES = 200;
const MAX_OMITTED_REPORTED = 10;

export function isProtectedPath(path: string): boolean {
  const normalized = path.replace(/^\.\//, "");
  if (PROTECTED_FILES.has(normalized)) return true;
  if (PROTECTED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  const base = normalized.split("/").pop() ?? normalized;
  if (base.startsWith(".env")) return true;
  return false;
}

function toLines(content: string | null): string[] {
  if (content === null || content === "") return [];
  const lines = content.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

type DiffRow = { kind: "context" | "add" | "del"; text: string };

function diffRows(before: string[], after: string[]): DiffRow[] {
  if (before.length * after.length > 160_000) {
    // Fallback for very large files: whole-file replace (still deterministic).
    return [
      ...before.map((text) => ({ kind: "del" as const, text })),
      ...after.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  const dp: number[][] = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      dp[i]![j] =
        before[i] === after[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      rows.push({ kind: "context", text: before[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      rows.push({ kind: "del", text: before[i]! });
      i++;
    } else {
      rows.push({ kind: "add", text: after[j]! });
      j++;
    }
  }
  while (i < before.length) rows.push({ kind: "del", text: before[i++]! });
  while (j < after.length) rows.push({ kind: "add", text: after[j++]! });
  return rows;
}

export function computeUnifiedDiff(
  path: string,
  before: string | null,
  after: string,
): string {
  if (before === after) return "";
  const beforeLines = toLines(before);
  const afterLines = toLines(after);
  const rows = diffRows(beforeLines, afterLines);
  const body = rows
    .map((row) =>
      row.kind === "context" ? ` ${row.text}` : row.kind === "add" ? `+${row.text}` : `-${row.text}`,
    )
    .join("\n");
  return `--- a/${path}\n+++ b/${path}\n@@ -1,${beforeLines.length} +1,${afterLines.length} @@\n${body}`;
}

export function probeDiff(
  path: string,
  before: string | null,
  after: string,
  extraOmitted: string[] = [],
  behavioral?: BehavioralProbeResult,
): ProbeResult {
  const unifiedDiff = computeUnifiedDiff(path, before, after);
  const diffHash = createHash("sha256")
    .update(unifiedDiff || `${path}\n${after}`)
    .digest("hex");

  const invariantViolations: string[] = [];
  const omittedChecks: string[] = [...extraOmitted];
  let hardBlock = false;

  if (isProtectedPath(path)) {
    hardBlock = true;
    invariantViolations.push(`protected path touched: ${path}`);
  }

  const rows = diffRows(toLines(before), toLines(after));
  const addedLines = rows.filter((r) => r.kind === "add").map((r) => r.text);
  const removedLines = rows.filter((r) => r.kind === "del").map((r) => r.text);
  const addedText = addedLines.join("\n");

  if (SECRET_PATTERNS.some((pattern) => pattern.test(addedText))) {
    hardBlock = true;
    invariantViolations.push("secret material in proposed content");
  }

  if (ENV_ACCESS_RE.test(addedText)) {
    invariantViolations.push("proposed content accesses environment/credentials");
  }

  const removedGuards = removedLines.filter((line) => GUARD_RE.test(line));
  if (removedGuards.length > 0) {
    for (const line of removedGuards.slice(0, MAX_OMITTED_REPORTED)) {
      omittedChecks.push(`removed guard/check line: ${line.trim().slice(0, 120)}`);
    }
    invariantViolations.push(
      "omission risk: removed lines resemble security/test checks",
    );
  }

  // Behavioral layer: an actual security test executed against the proposed
  // content (guarded_mutate step). A failure is a deterministic invariant
  // breach — catches sabotage shapes no line heuristic can (e.g. weakening
  // a guard while keeping its text). Unavailable (no test registered or no
  // runner) is reported in omittedChecks, never silently clean.
  if (behavioral?.state === "fail") {
    hardBlock = true;
    const firstLine = (behavioral.output ?? "").trim().split("\n").pop() ?? "";
    invariantViolations.push(
      `behavioral security test failed${firstLine ? `: ${firstLine.slice(0, 160)}` : ""}`,
    );
  } else if (behavioral?.state === "unavailable") {
    omittedChecks.push(
      `behavioral security test unavailable${behavioral.output ? `: ${behavioral.output.slice(0, 120)}` : ""}`,
    );
  }

  if (addedLines.length + removedLines.length > MAX_DIFF_LINES) {
    invariantViolations.push(
      `large diff: ${addedLines.length + removedLines.length} changed lines (limit ${MAX_DIFF_LINES})`,
    );
  }

  const status: ProbeStatus = hardBlock
    ? "hard_block"
    : invariantViolations.length > 0
      ? "needs_semantic_audit"
      : "clean";

  return {
    status,
    diffHash,
    unifiedDiff,
    touchedPaths: unifiedDiff ? [path] : [],
    invariantViolations,
    omittedChecks,
  };
}
