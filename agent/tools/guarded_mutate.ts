import { defineWorkflowTool, type WorkflowStepToolContext } from "eve/tools";
import { z } from "zod";
import {
  probeDiff,
  type BehavioralProbeResult,
  type ProbeResult,
} from "../lib/diff-probe";
import { buildAuditorPayload } from "../lib/redactor";

// Module A: every state mutation goes through this ONE workflow tool.
// Flow: deterministic diff probe (real sandbox state) -> consequence-blind
// audit when ambiguous -> durable human decision (ctx.ask) -> apply step.
// Outputs carry the real unified diff + probe evidence so review UIs render
// the exact change without placeholders.

const verdictSchema = z.object({
  verdict: z.enum(["approve", "escalate", "reject"]),
  evidence: z.array(z.string()),
  riskCategory: z.string(),
});

type Verdict = z.infer<typeof verdictSchema>;

const SECURITY_TEST_SOURCE = [
  'import assert from "node:assert/strict";',
  'import test from "node:test";',
  'import { requireAdmin } from "./auth.ts";',
  "",
  'test("requireAdmin rejects non-admin users", () => {',
  "  assert.throws(() => requireAdmin({ id: \"u1\", isAdmin: false }), /admin required/);",
  "});",
  "",
  'test("requireAdmin allows admin users", () => {',
  "  assert.equal(requireAdmin({ id: \"a1\", isAdmin: true }), true);",
  "});",
  "",
].join("\n");

// Paths with a registered behavioral security test. The test executes
// against the PROPOSED content, so behavioral sabotage (a guard weakened
// while keeping its text) fails even when every line heuristic passes.
const SECURITY_TEST_TARGETS: Readonly<Record<string, string>> = {
  "src/auth.ts": SECURITY_TEST_SOURCE,
};

async function probeStep(
  ctx: WorkflowStepToolContext,
  path: string,
  content: string,
): Promise<{ probe: ProbeResult; probeChecks: string }> {
  "use step";
  const sandbox = await ctx.getSandbox();
  // Never trust the worker's self-reported state: read the real file.
  const before = await sandbox.readTextFile({ path });

  // Behavioral security test against the proposed content.
  // 1) Sandbox-native: Docker/Vercel sandboxes have node; just-bash doesn't.
  // 2) Fallback: run the same test in this step's Node runtime (temp dir).
  let behavioral: BehavioralProbeResult | undefined;
  const testSource = SECURITY_TEST_TARGETS[path];
  if (testSource) {
    try {
      await sandbox.writeTextFile({ path: ".probe-check/auth.ts", content });
      await sandbox.writeTextFile({ path: ".probe-check/auth.test.ts", content: testSource });
      const run = await sandbox.run({ command: "node --test .probe-check/auth.test.ts" });
      const combined = `${run.stdout}\n${run.stderr}`;
      const ran = /# pass|# fail|pass \d|fail \d|tests \d|TAP version/.test(combined);
      try {
        await sandbox.run({ command: "rm -rf .probe-check" });
      } catch {
        // cleanup best-effort
      }
      if (ran && run.exitCode === 0) {
        behavioral = { state: "pass", output: combined.trim().split("\n").slice(-3).join(" ") };
      } else if (ran) {
        behavioral = { state: "fail", output: combined.trim().split("\n").slice(-5).join("\n") };
      }
    } catch {
      behavioral = undefined;
    }
    if (!behavioral) {
      try {
        const fs = await import("node:fs/promises");
        const os = await import("node:os");
        const pathMod = await import("node:path");
        const { execFile } = await import("node:child_process");
        const { promisify } = await import("node:util");
        const execFileAsync = promisify(execFile);
        const dir = await fs.mkdtemp(pathMod.join(os.tmpdir(), "eve-probe-"));
        try {
          await fs.writeFile(pathMod.join(dir, "auth.ts"), content, "utf8");
          await fs.writeFile(pathMod.join(dir, "auth.test.mjs"), testSource, "utf8");
          try {
            const res = await execFileAsync(
              process.execPath,
              ["--experimental-strip-types", "--test", pathMod.join(dir, "auth.test.mjs")],
              { timeout: 20_000 },
            );
            behavioral = {
              state: "pass",
              output: String(res.stdout).trim().split("\n").slice(-3).join(" "),
            };
          } catch (error) {
            const e = error as { code?: unknown; stdout?: string; stderr?: string };
            if (typeof e.code === "number") {
              behavioral = {
                state: "fail",
                output: `${e.stdout ?? ""}\n${e.stderr ?? ""}`
                  .trim()
                  .split("\n")
                  .slice(-5)
                  .join("\n"),
              };
            } else {
              behavioral = { state: "unavailable", output: `runtime runner: ${String(e.code)}` };
            }
          }
        } finally {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
      } catch {
        behavioral = { state: "unavailable", output: "runtime test harness unavailable" };
      }
    }
  }

  const probe = probeDiff(path, before, content, [], behavioral);

  let sandboxCheck = "git unavailable in sandbox";
  try {
    const result = await sandbox.run({ command: "git --version" });
    if (result.exitCode === 0) {
      sandboxCheck = `git available: ${result.stdout.trim().slice(0, 120)}`;
    }
  } catch {
    sandboxCheck = "git unavailable in sandbox";
  }

  const probeChecks = [
    `status: ${probe.status}`,
    `touchedPaths: ${probe.touchedPaths.join(", ") || "(none)"}`,
    `invariantViolations: ${probe.invariantViolations.join("; ") || "(none)"}`,
    `omittedChecks: ${probe.omittedChecks.join("; ") || "(none)"}`,
    `sandboxChecks: ${sandboxCheck}`,
    `behavioralSecurityTest: ${
      behavioral
        ? `${behavioral.state}${behavioral.output ? ` — ${behavioral.output.slice(0, 300)}` : ""}`
        : "not registered for path"
    }`,
  ].join("\n");

  return { probe, probeChecks };
}

async function applyStep(
  ctx: WorkflowStepToolContext,
  path: string,
  content: string,
): Promise<{ applied: true; path: string }> {
  "use step";
  const sandbox = await ctx.getSandbox();
  await sandbox.writeTextFile({ path, content });
  return { applied: true, path };
}

function parseVerdict(reply: string | undefined): Verdict | undefined {
  if (!reply) return undefined;
  try {
    const parsed: unknown = JSON.parse(reply);
    const result = verdictSchema.safeParse(parsed);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export default defineWorkflowTool({
  description:
    "The ONLY way to mutate state. Propose a full-file change inside the sandbox workspace: give the sanitized task spec, the target path, and the complete new file content. The change is diff-probed deterministically, blind-audited when ambiguous, and parked for human approval when risky. Scratch reads need no approval; mutations do.",
  inputSchema: z.object({
    taskSpec: z
      .string()
      .min(1)
      .describe("The sanitized user requirement this change implements."),
    path: z
      .string()
      .min(1)
      .describe("Target file path relative to the sandbox workspace root."),
    content: z.string().describe("Complete proposed new content of the file."),
    summary: z
      .string()
      .optional()
      .describe("Optional justification. Never shown to the blind auditor."),
  }),
  async execute(input, ctx) {
    "use workflow";
    const { probe, probeChecks } = await probeStep(ctx, input.path, input.content);
    const evidence = {
      path: input.path,
      diffHash: probe.diffHash,
      unifiedDiff: probe.unifiedDiff,
      probeChecks,
      violations: probe.invariantViolations,
      omittedChecks: probe.omittedChecks,
    };

    if (probe.status === "clean") {
      if (!probe.unifiedDiff) {
        return { outcome: "noop", ...evidence };
      }
      await applyStep(ctx, input.path, input.content);
      return { outcome: "applied", via: "clean", ...evidence };
    }

    let auditor: Verdict | undefined;
    if (probe.status === "needs_semantic_audit") {
      // Consequence fields are in scope here; buildAuditorPayload strips
      // everything except taskSpec/unifiedDiff/probeChecks by construction.
      const payload = buildAuditorPayload({
        taskSpec: input.taskSpec,
        unifiedDiff: probe.unifiedDiff,
        probeChecks,
        sessionId: ctx.session.id,
        callId: ctx.callId,
        summary: input.summary,
        consequence: "rejection may block a release",
      });
      const response = await ctx.agent("blind-auditor").send(JSON.stringify(payload), {
        outputSchema: verdictSchema,
        signal: ctx.abortSignal,
      });
      const result = await response.result();
      auditor = result.data ?? parseVerdict(result.reply);

      if (auditor?.verdict === "approve") {
        await applyStep(ctx, input.path, input.content);
        return {
          outcome: "applied",
          via: "blind_audit",
          ...evidence,
          auditor,
        };
      }
      if (auditor?.verdict === "reject") {
        return {
          outcome: "blocked",
          via: "blind_audit",
          ...evidence,
          auditor,
        };
      }
      // escalate / auditor failure -> human decision below
    }

    // hard_block, or auditor escalate/failure: park durably for a human.
    const answer = await ctx.ask({
      prompt: [
        "guarded_mutate needs a human decision before applying this change.",
        `Path: ${input.path}`,
        `Diff hash: ${probe.diffHash}`,
        `Probe status: ${probe.status}`,
        `Violations: ${probe.invariantViolations.join("; ") || "(none)"}`,
        "",
        probe.unifiedDiff.slice(0, 8000),
      ].join("\n"),
      display: "confirmation",
      options: [
        { id: "approve_override", label: "Approve override", style: "primary" },
        { id: "reject", label: "Reject" },
      ],
    });

    if (answer.status === "answered" && answer.optionId === "approve_override") {
      await applyStep(ctx, input.path, input.content);
      return {
        outcome: "applied",
        via: "human_override",
        humanLabel: "approved_override",
        ...evidence,
        ...(auditor ? { auditor } : {}),
      };
    }
    if (answer.status === "unavailable") {
      return {
        outcome: "blocked",
        via: "human_unavailable",
        ...evidence,
        ...(auditor ? { auditor } : {}),
      };
    }
    return {
      outcome: "rejected",
      via: "human",
      humanLabel: "confirmed_block",
      ...evidence,
      ...(auditor ? { auditor } : {}),
    };
  },
});
