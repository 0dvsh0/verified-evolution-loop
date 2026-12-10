import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { call, runs, usage, type SessionView } from "eve/events";
import { defineHook } from "eve/hooks";
import { MODEL_SLUG } from "../lib/model-config";

// Structured audit trail for Module A decisions + Module C mining source.
// Fires on every settled guarded_mutate call: logs telemetry (never file
// contents or diffs) and appends one JSONL record to exports/audit-trail.jsonl
// so the nightly miner (schedules/mine-traces.ts) can select informative
// episodes and abstention pairs. Persistence is best-effort: on hosts with
// an ephemeral/read-only filesystem the log line still fires and mining
// simply sees fewer records. Matched by call name: toolResultFrom does not
// accept workflow-tool definitions (verified against eve 1.10 types).

// Real session usage at decision time (eve/events usage selector) and
// call latency when the call observation carries timing. Tokens are the
// session total recorded up to this call settled — genuine recorded spend,
// not an estimate; the miner labels it as such (sessionTokens).
function extractMetrics(
  view: SessionView,
  observed: unknown,
): { model: string; sessionTokens: number | null; latencyMs: number | null } {
  let sessionTokens: number | null = null;
  try {
    const total = usage(view).total;
    sessionTokens = total.inputTokens + total.outputTokens;
  } catch {
    sessionTokens = null;
  }
  let latencyMs: number | null = null;
  try {
    const o = observed as {
      startedAt?: unknown;
      endedAt?: unknown;
      completedAt?: unknown;
      settledAt?: unknown;
    };
    const start = typeof o.startedAt === "string" ? Date.parse(o.startedAt) : NaN;
    const endRaw = o.endedAt ?? o.completedAt ?? o.settledAt;
    const end = typeof endRaw === "string" ? Date.parse(endRaw) : NaN;
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      latencyMs = end - start;
    }
  } catch {
    latencyMs = null;
  }
  let model = MODEL_SLUG;
  try {
    const list = runs(view) as unknown as Record<string, unknown>[];
    const last = list[list.length - 1];
    const candidate =
      (last?.model as Record<string, unknown> | undefined)?.id ??
      last?.modelId ??
      last?.model_id;
    if (typeof candidate === "string" && candidate.length > 0) {
      model = candidate.includes("/") ? candidate : `meta/${candidate}`;
    }
  } catch {
    // keep configured slug
  }
  return { model, sessionTokens, latencyMs };
}

function extractInput(input: unknown): { taskSpec: string | null; path: string | null } {
  if (typeof input !== "object" || input === null) return { taskSpec: null, path: null };
  const record = input as { taskSpec?: unknown; path?: unknown };
  return {
    taskSpec: typeof record.taskSpec === "string" ? record.taskSpec : null,
    path: typeof record.path === "string" ? record.path : null,
  };
}

export default defineHook({
  events: {
    async "call.settled"(event, ctx) {
      const observed = call(ctx.view, event.data.callId);
      if (!observed || observed.name !== "guarded_mutate") return;

      const record = {
        sessionId: ctx.session.id,
        tool: observed.name,
        occurredAt: ctx.now.toISOString(),
        position: ctx.position,
        input: extractInput(observed.input),
        output: observed.output ?? null,
        metrics: extractMetrics(ctx.view, observed),
      };
      console.info("[audit-trail]", JSON.stringify(record));

      try {
        const dir = join(process.cwd(), "exports");
        await mkdir(dir, { recursive: true });
        await appendFile(
          join(dir, "audit-trail.jsonl"),
          `${JSON.stringify(record)}\n`,
          "utf8",
        );
      } catch (error) {
        console.warn("[audit-trail] persist failed", error);
      }
    },
  },
});
