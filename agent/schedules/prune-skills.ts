import { defineSchedule } from "eve/schedules";

// Post-checkpoint prune sweep (Module D.2). Weekly handler (deterministic
// code, no model turn, no HITL): finds the newest `eve eval` artifact file
// containing distillation-prune results, applies the criterion
// (pass^3 skill-off + zero control regressions) via lib/skill-ablation,
// and writes exports/prune-list.json. A human/agent then feeds prunable
// entries to prune_skill_pr. Run the measurement first:
//   pnpm exec eve eval --strict --repeat 3 distillation-prune
export default defineSchedule({
  cron: "0 3 * * 1",
  timezone: "UTC",
  async run() {
    try {
      const { readdir, readFile, mkdir, writeFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const { buildPruneList, parseEvalResultLines } = await import(
        "../lib/skill-ablation"
      );

      const cwd = process.cwd();
      const evalsDir = join(cwd, ".eve", "evals");
      const dirs = (await readdir(evalsDir)).sort().reverse();

      let resultsText = "";
      let source = "";
      for (const dir of dirs) {
        const candidate = join(evalsDir, dir, "results.jsonl");
        try {
          const text = await readFile(candidate, "utf8");
          if (text.includes("distillation-prune")) {
            resultsText = text;
            source = candidate;
            break;
          }
        } catch {
          // try the next artifact directory
        }
      }
      if (!resultsText) {
        console.warn("[prune-skills] no distillation-prune eval artifacts found; run eve eval first");
        return;
      }

      const casesDoc = JSON.parse(
        await readFile(join(cwd, "evals", "data", "skill-ablation.json"), "utf8"),
      ) as { cases: { skill: string | null; kind: string }[] };

      const list = buildPruneList(
        parseEvalResultLines(resultsText),
        casesDoc.cases,
        source,
      );
      const outDir = join(cwd, "exports");
      await mkdir(outDir, { recursive: true });
      await writeFile(join(outDir, "prune-list.json"), `${JSON.stringify(list, null, 2)}\n`, "utf8");
      console.info(
        "[prune-skills]",
        JSON.stringify({ source, skills: list.skills.map((s) => s.skill), prunable: list.skills.filter((s) => s.prunable).map((s) => s.skill) }),
      );
    } catch (error) {
      console.warn("[prune-skills] sweep failed", error);
    }
  },
});
