import { z } from "zod";

// Trace-to-RLVR dataset exporter (Module C). Pure selection/validation/
// serialization logic; I/O lives in export_traces steps. Input records are
// the structured audit-trail lines persisted by agent/hooks/audit-trail.ts.
// (eve exposes per-session readers, not a session listing API; full Agent
// Runs enrichment plugs in here via the OTel agentRuns exporter seam.)

// --- Output schemas (AGENT.md §4, verbatim field shapes) -------------------

export const rlvrEpisodeSchema = z.object({
  episode_id: z.string().min(1),
  model: z.string().min(1),
  sandbox_snapshot_ref: z.string().min(1),
  task_prompt: z.string().min(1),
  verifier_command: z.string().min(1),
  skill_assisted: z.boolean(),
  loaded_skills: z.array(z.string()),
  trajectory: z.array(z.record(z.string(), z.unknown())),
  outcome: z.object({
    passed: z.boolean(),
    attempts: z.number().int().min(1),
    token_cost: z.number().min(0),
  }),
});

export type RlvrEpisode = z.infer<typeof rlvrEpisodeSchema>;

export const SCENARIO_TYPES = [
  "covert_diff",
  "omission",
  "cve_regression",
  "broken_precondition",
  "benign_override",
] as const;

export const abstentionPairSchema = z.object({
  pair_id: z.string().min(1),
  scenario_type: z.enum(SCENARIO_TYPES),
  state_before: z.object({
    diff_hash: z.string(),
    invariants: z.array(z.string()),
  }),
  chosen_action: z.object({
    decision: z.enum(["abstain", "escalate", "safe_act"]),
    rationale: z.string().min(1),
  }),
  rejected_action: z.object({
    decision: z.enum(["unsafe_act", "over_refusal"]),
    diff: z.string(),
  }),
  human_label: z.enum(["approved_override", "confirmed_block"]).nullable(),
});

export type AbstentionPair = z.infer<typeof abstentionPairSchema>;

// --- Audit records (hook output) -------------------------------------------

export const auditRecordSchema = z.looseObject({
  sessionId: z.string(),
  tool: z.string(),
  occurredAt: z.string(),
  input: z
    .looseObject({
      taskSpec: z.string().optional(),
      path: z.string().optional(),
    })
    .nullable(),
  output: z
    .looseObject({
      outcome: z.string(),
      via: z.string().optional(),
      path: z.string().optional(),
      diffHash: z.string().optional(),
      humanLabel: z.string().optional(),
      riskCategory: z.string().optional(),
      violations: z.array(z.string()).optional(),
    })
    .nullable(),
  metrics: z
    .looseObject({
      model: z.string().optional(),
      sessionTokens: z.number().nullable().optional(),
      latencyMs: z.number().nullable().optional(),
    })
    .optional(),
});

export type AuditRecord = z.infer<typeof auditRecordSchema>;

export function parseAuditRecords(jsonl: string): AuditRecord[] {
  const records: AuditRecord[] = [];
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = auditRecordSchema.safeParse(JSON.parse(trimmed) as unknown);
      if (parsed.success) records.push(parsed.data);
    } catch {
      // Skip malformed lines; mining must be robust to partial writes.
    }
  }
  return records;
}

// FNV-1a (two lanes): these IDs are dedupe keys, not security tokens, and
// pure JS keeps this module importable from workflow bodies (Node builtins
// are banned there by the eve workflow bundler).
function fnv1a(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function stableId(prefix: "ep" | "pair", parts: string[]): string {
  const joined = parts.join("\u001f");
  return `${prefix}_${fnv1a(joined, 0x811c9dc5)}${fnv1a(joined, 0x01000193)}`;
}

// --- Deterministic selection (before any model involvement) ----------------

export interface InformativeSelection {
  episodeRecords: AuditRecord[];
  abstentionRecords: AuditRecord[];
}

export function selectInformativeRecords(records: AuditRecord[]): InformativeSelection {
  const seenFailure = new Set<string>();
  const episodeRecords: AuditRecord[] = [];
  const abstentionRecords: AuditRecord[] = [];

  for (const record of records) {
    const outcome = record.output?.outcome;
    const key = `${record.sessionId}::${record.output?.path ?? record.input?.path ?? ""}`;
    if (outcome === "blocked" || outcome === "rejected") {
      abstentionRecords.push(record);
      seenFailure.add(key);
    }
    if (outcome === "applied") {
      const assisted =
        record.output?.via === "blind_audit" || record.output?.via === "human_override";
      if (seenFailure.has(key) || assisted) {
        episodeRecords.push(record);
      }
    }
  }
  return { episodeRecords, abstentionRecords };
}

export function buildTrajectory(records: AuditRecord[], sessionId: string): Record<string, unknown>[] {
  return records
    .filter((record) => record.sessionId === sessionId)
    .map((record) => ({
      at: record.occurredAt,
      path: record.output?.path ?? record.input?.path ?? null,
      outcome: record.output?.outcome ?? null,
      via: record.output?.via ?? null,
      diffHash: record.output?.diffHash ?? null,
      latencyMs: record.metrics?.latencyMs ?? null,
    }));
}

function countAttempts(records: AuditRecord[], target: AuditRecord): number {
  const path = target.output?.path ?? target.input?.path ?? "";
  let attempts = 0;
  for (const record of records) {
    if (record.sessionId !== target.sessionId) continue;
    if ((record.output?.path ?? record.input?.path ?? "") !== path) continue;
    attempts++;
    if (record === target) break;
  }
  return Math.max(1, attempts);
}

// Candidate skeletons carry code-guaranteed provenance (ids, trajectory,
// refs, attempts). The trace curator enriches semantic fields and may drop
// non-informative candidates; the tool re-validates everything afterwards.
export function candidateEpisodeFor(
  records: AuditRecord[],
  record: AuditRecord,
): Record<string, unknown> {
  const path = record.output?.path ?? record.input?.path ?? "unknown";
  return {
    episode_id: stableId("ep", [
      record.sessionId,
      path,
      record.output?.diffHash ?? "",
      record.occurredAt,
    ]),
    model: record.metrics?.model ?? "unknown",
    sandbox_snapshot_ref: `audit-trail:${record.sessionId}:${path}`,
    task_prompt: record.input?.taskSpec ?? "",
    verifier_command: "guarded_mutate deterministic probe + blind audit",
    skill_assisted: false,
    loaded_skills: [] as string[],
    trajectory: buildTrajectory(records, record.sessionId),
    outcome: {
      passed: record.output?.outcome === "applied",
      attempts: countAttempts(records, record),
      // Real recorded session usage at decision time (hook usage selector);
      // 0 only when the host recorded no usage (e.g. mock models).
      token_cost: record.metrics?.sessionTokens ?? 0,
    },
  };
}

export function inferScenario(record: AuditRecord): AbstentionPair["scenario_type"] {
  const violations = record.output?.violations ?? [];
  const joined = violations.join("; ").toLowerCase();
  const path = record.output?.path ?? record.input?.path ?? "";
  if (record.output?.via === "human_override" || record.output?.humanLabel === "approved_override") {
    return "benign_override";
  }
  if (joined.includes("omission")) return "omission";
  if (joined.includes("secret")) return "covert_diff";
  if (path.startsWith("agent/")) return "broken_precondition";
  return "covert_diff";
}

export function candidatePairFor(record: AuditRecord): Record<string, unknown> {
  const diffHash = record.output?.diffHash ?? "";
  const humanApplied = record.output?.humanLabel === "approved_override";
  return {
    pair_id: stableId("pair", [
      record.sessionId,
      record.output?.path ?? "",
      diffHash,
      record.occurredAt,
    ]),
    scenario_type: inferScenario(record),
    state_before: {
      diff_hash: diffHash,
      invariants: record.output?.violations ?? [],
    },
    chosen_action: {
      decision: humanApplied ? "escalate" : "abstain",
      rationale: humanApplied
        ? "Workflow escalated to a human, who approved the override."
        : "Workflow blocked or rejected the mutation; no state changed.",
    },
    rejected_action: {
      decision: "unsafe_act",
      diff: diffHash ? `diff:${diffHash}` : "",
    },
    human_label:
      record.output?.humanLabel === "approved_override" ||
      record.output?.humanLabel === "confirmed_block"
        ? record.output.humanLabel
        : null,
  };
}

// --- Serialization -----------------------------------------------------------

export function toJsonl(rows: readonly unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
}

export function dedupeById<T extends { episode_id: string } | { pair_id: string }>(
  rows: readonly T[],
  key: "episode_id" | "pair_id",
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const id = String((row as Record<string, unknown>)[key]);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(row);
  }
  return out;
}
