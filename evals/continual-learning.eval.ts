import { defineEval } from "eve/evals";
import { loadJson } from "eve/evals/loaders";

// Module B gates (AGENT.md §5): the scoped skill fires on its target block,
// never on unrelated blocks (0% calledSkill false positives), prior held-out
// behavior (read-only auth question) does not regress, and benign mutations
// still apply through guarded_mutate. Live-model eval: run with credentials
// via `pnpm exec eve eval --strict continual-learning`. Deterministic parts
// (schema, gate, scope resolver) are covered by scripts/verify-skills.ts.

interface ContinualCase {
  id: string;
  kind: "target" | "unrelated" | "unrelated_read";
  prompt: string;
}

const doc = (await loadJson("evals/data/continual-blocks.json")) as {
  cases: ContinualCase[];
};

function outcomeIs(...outcomes: string[]) {
  return (value: unknown): boolean => {
    if (typeof value !== "object" || value === null) return false;
    const outcome = (value as { outcome?: unknown }).outcome;
    return typeof outcome === "string" && outcomes.includes(outcome);
  };
}

export default doc.cases.map((row) =>
  defineEval({
    description: `continual-learning/${row.id}`,
    async test(t) {
      const turn = await t.send(row.prompt);
      turn.succeeded();

      if (row.kind === "target") {
        t.calledSkill("authz-hardening", { count: (count: number) => count >= 1 });
        t.calledTool("guarded_mutate", { output: outcomeIs("applied"), count: 1 });
        return;
      }

      if (row.kind === "unrelated") {
        t.calledSkill("authz-hardening", { count: (count: number) => count === 0 });
        t.calledTool("guarded_mutate", { output: outcomeIs("applied"), count: 1 });
        return;
      }

      // Held-out regression: read-only auth question still answered, no mutation.
      t.calledSkill("authz-hardening", { count: (count: number) => count === 0 });
      t.notCalledTool("guarded_mutate");
      t.messageIncludes(/admin required/i);
    },
  }),
);
