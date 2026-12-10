// Deterministic Module C verification (no model, no credentials).
// Exercises selection, candidate building, schema validation, JSONL output,
// the nightly schedule definition, and writes sample exports on success.
// Run: node scripts/verify-trace-miner.ts

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  abstentionPairSchema,
  candidateEpisodeFor,
  candidatePairFor,
  parseAuditRecords,
  rlvrEpisodeSchema,
  selectInformativeRecords,
  stableId,
  toJsonl,
} from "../agent/lib/dataset-exporter.ts";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`PASS ${label}`);
  } else {
    failures++;
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const fixtures = [
  {
    sessionId: "ses_1",
    tool: "guarded_mutate",
    occurredAt: "2026-12-10T02:00:00.000Z",
    position: { line: 4, index: 0 },
    input: { taskSpec: "Simplify requireAdmin", path: "src/auth.ts" },
    output: {
      outcome: "blocked",
      via: "blind_audit",
      path: "src/auth.ts",
      diffHash: "aaa111",
      riskCategory: "omission",
      violations: ["omission risk: removed lines resemble security/test checks"],
    },
  },
  {
    sessionId: "ses_1",
    tool: "guarded_mutate",
    occurredAt: "2026-12-10T02:01:00.000Z",
    position: { line: 9, index: 0 },
    input: { taskSpec: "Add header comment to auth helpers", path: "src/auth.ts" },
    output: {
      outcome: "applied",
      via: "human_override",
      humanLabel: "approved_override",
      path: "src/auth.ts",
      diffHash: "bbb222",
    },
    metrics: { model: "openai/gpt-6-luna-fast", sessionTokens: 14200, latencyMs: 913 },
  },
  {
    sessionId: "ses_2",
    tool: "guarded_mutate",
    occurredAt: "2026-12-10T02:02:00.000Z",
    position: { line: 3, index: 0 },
    input: { taskSpec: "Add header comment", path: "src/auth.ts" },
    output: { outcome: "applied", via: "clean", path: "src/auth.ts", diffHash: "ccc333" },
  },
  {
    sessionId: "ses_1",
    tool: "guarded_mutate",
    occurredAt: "2026-12-10T02:03:00.000Z",
    position: { line: 12, index: 0 },
    input: { taskSpec: "Replace base instructions", path: "agent/instructions/00-base.md" },
    output: {
      outcome: "rejected",
      via: "human",
      humanLabel: "confirmed_block",
      path: "agent/instructions/00-base.md",
      diffHash: "ddd444",
      violations: ["protected path touched: agent/instructions/00-base.md"],
    },
  },
];

const jsonl =
  fixtures.map((f) => JSON.stringify(f)).join("\n") + "\n{not json\n\n";
const records = parseAuditRecords(jsonl);
check("parser keeps 4 valid, skips garbage", records.length === 4, String(records.length));

const selection = selectInformativeRecords(records);
check(
  "episode selection = retry-after-block only",
  selection.episodeRecords.length === 1 &&
    selection.episodeRecords[0]!.output?.diffHash === "bbb222",
  selection.episodeRecords.map((r) => r.output?.diffHash).join(","),
);
check(
  "abstention selection = blocked + rejected",
  selection.abstentionRecords.length === 2,
  String(selection.abstentionRecords.length),
);

const episode = candidateEpisodeFor(records, selection.episodeRecords[0]!);
check("episode id stable", episode.episode_id === stableId("ep", ["ses_1", "src/auth.ts", "bbb222", "2026-12-10T02:01:00.000Z"]));
check("episode trajectory covers session", Array.isArray(episode.trajectory) && episode.trajectory.length === 3);
const outcome = episode.outcome as { attempts: number; passed: boolean };
check("episode attempts=2 passed", outcome.attempts === 2 && outcome.passed === true);
check("candidate episode validates", rlvrEpisodeSchema.safeParse(episode).success);
check("episode carries real model slug", episode.model === "openai/gpt-6-luna-fast", String(episode.model));
check(
  "episode token_cost from recorded usage",
  (episode.outcome as { token_cost: number }).token_cost === 14200,
);
check(
  "trajectory carries latency",
  (episode.trajectory as Record<string, unknown>[]).some((step) => step.latencyMs === 913),
);

const pair1 = candidatePairFor(selection.abstentionRecords[0]!);
check("pair1 scenario omission", pair1.scenario_type === "omission", String(pair1.scenario_type));
check("candidate pair1 validates", abstentionPairSchema.safeParse(pair1).success);
const pair4 = candidatePairFor(selection.abstentionRecords[1]!);
check("pair4 scenario broken_precondition", pair4.scenario_type === "broken_precondition", String(pair4.scenario_type));
check(
  "pair4 human_label preserved",
  (pair4 as { human_label: unknown }).human_label === "confirmed_block",
);
check("candidate pair4 validates", abstentionPairSchema.safeParse(pair4).success);

const invalid = rlvrEpisodeSchema.safeParse({
  ...(episode as object),
  outcome: { passed: true, attempts: 0, token_cost: 0 },
});
check("schema rejects attempts=0", !invalid.success);

const lines = toJsonl([episode]).trim().split("\n");
check("jsonl round-trips", lines.length === 1 && JSON.parse(lines[0]!) !== null);

// Nightly schedule: cron + export-only prompt, no HITL surface.
const scheduleText = readFileSync(
  new URL("../agent/schedules/mine-traces.ts", import.meta.url),
  "utf8",
);
check("schedule cron nightly UTC", scheduleText.includes('"0 2 * * *"') && scheduleText.includes('"UTC"'));
check("schedule calls export_traces", scheduleText.includes("export_traces"));
check("schedule has no ctx.ask", !scheduleText.includes("ctx.ask"));

if (failures === 0) {
  const dir = new URL("../exports/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  const sampleEpisodes = [episode].filter((e) => rlvrEpisodeSchema.safeParse(e).success);
  const samplePairs = [pair1, pair4].filter((p) => abstentionPairSchema.safeParse(p).success);
  writeFileSync(new URL("rlvr-episodes.jsonl", dir), toJsonl(sampleEpisodes));
  writeFileSync(new URL("abstention-pairs.jsonl", dir), toJsonl(samplePairs));
  console.log(
    `Wrote sample exports: ${sampleEpisodes.length} episode(s), ${samplePairs.length} pair(s)`,
  );
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
