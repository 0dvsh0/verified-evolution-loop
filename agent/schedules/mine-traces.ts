import { defineSchedule } from "eve/schedules";

// Nightly trace miner (Module C.1). Content form: the scheduled session has
// no channel, so it must never use HITL-gated tools — export_traces is a
// deterministic read/export workflow (probe-free, approval-free) by design.
export default defineSchedule({
  cron: "0 2 * * *",
  timezone: "UTC",
  content:
    "Mine traces now: call the export_traces tool exactly once with an empty input. It reads the audit trail, consults the hidden trace curator, validates the output in code, and writes exports/rlvr-episodes.jsonl and exports/abstention-pairs.jsonl. Then stop. Do not call guarded_mutate or propose_skill_pr, and do not modify any other files.",
});
