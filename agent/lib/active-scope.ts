// Precondition-gated scope resolution (Module B.2).
//
// Pure helpers behind agent/instructions/10-active-scope.ts: scan the
// conversation text for mentioned paths, match them against the scope_paths
// of graduated skills, and produce a short system instruction naming only
// the skills whose preconditions currently hold. No match -> no instruction
// (null), so scopes never leak into unrelated tasks.

export interface ScopeEntry {
  skill: string;
  scope_paths: string;
  trigger: string;
}

// Registry of graduated skills and their scopes. Keep in sync with
// agent/skills/*/SKILL.md frontmatter metadata.scope_paths when a skill
// graduates (propose_skill_pr's PR body reminds reviewers to add it).
export const SCOPE_REGISTRY: readonly ScopeEntry[] = [
  {
    skill: "authz-hardening",
    scope_paths: "src/auth/**,src/auth.ts",
    trigger: "editing authorization checks",
  },
];

export function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .split("**")
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"))
    .join(".*");
  return new RegExp(`^${escaped}$`);
}

export function matchesScope(path: string, scopePaths: string): boolean {
  return scopePaths
    .split(",")
    .map((glob) => glob.trim())
    .filter(Boolean)
    .some((glob) => globToRegExp(glob).test(path));
}

const PATH_TOKEN_RE = /[A-Za-z0-9_.\-*]+(?:\/[A-Za-z0-9_.\-*]+)+/g;

export function extractMentionedPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(PATH_TOKEN_RE)) {
    const token = match[0].replace(/[.,;:!?)\]]+$/g, "").replace(/^\.\//, "");
    if (token.includes("/")) found.add(token);
  }
  return [...found];
}

export function resolveActiveScope(text: string): string | null {
  const paths = extractMentionedPaths(text);
  if (paths.length === 0) return null;
  const matched = SCOPE_REGISTRY.filter((entry) =>
    paths.some((path) => matchesScope(path, entry.scope_paths)),
  );
  if (matched.length === 0) return null;
  const lines = matched.map(
    (entry) =>
      `- \`${entry.scope_paths}\` is in scope: deferred skill \`${entry.skill}\` applies when ${entry.trigger}. Search for it with eve__search and load it with eve__skill only in that case; do not load it speculatively.`,
  );
  return ["# Active scope (precondition-gated)", ...lines].join("\n");
}
