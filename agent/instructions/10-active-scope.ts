import { defineDynamic, defineInstructions } from "eve/instructions";
import { resolveActiveScope } from "../lib/active-scope";

// Precondition-gated scope resolver (Module B.2). Runs before model calls:
// scans the conversation for mentioned paths and injects a system
// instruction naming only the deferred skills whose scope_paths match.
// No scope match -> null (nothing injected), so unrelated blocks stay clean.
// The immutable base contract (00-base.md) is never modified by this file.
export default defineDynamic(async (ctx) => {
  if (!ctx.turn) return null;
  const content = await ctx.memo(["active-scope", ctx.turn.id], async () => {
    const messages = await ctx.messages();
    const text = messages.map((message) => JSON.stringify(message)).join("\n");
    return resolveActiveScope(text);
  });
  if (!content) return null;
  return defineInstructions({ content, role: "system" });
});
