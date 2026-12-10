// Control Room API payload builders (pure; transport in channels/control-room.ts
// and vite.config.ts middleware). All handlers read real exports/ files and
// real skill sources — no placeholder data. Missing files degrade to empty
// collections with an explicit `source` note, never fabricated rows.

export interface ApiResponse {
  status: number;
  contentType: string;
  body: string;
  filename?: string;
}

export type FileReader = (relPath: string) => string | null;

function jsonResponse(value: unknown, status = 200): ApiResponse {
  return { status, contentType: "application/json", body: JSON.stringify(value) };
}

function parseJsonl(text: string | null): Record<string, unknown>[] {
  if (!text) return [];
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null) {
        rows.push(parsed as Record<string, unknown>);
      }
    } catch {
      // skip malformed lines
    }
  }
  return rows;
}

export function handleExports(
  kind: "rlvr" | "abstention" | "prune-list",
  download: boolean,
  read: FileReader,
): ApiResponse {
  if (kind === "prune-list") {
    const text = read("exports/prune-list.json");
    if (download) {
      return {
        status: 200,
        contentType: "application/json",
        body: text ?? "{}\n",
        filename: "prune-list.json",
      };
    }
    if (!text) {
      return jsonResponse({
        generatedFrom: null,
        minRepeats: 3,
        control: null,
        skills: [],
        note: "No prune list yet — run eve eval --repeat 3 distillation-prune, then the prune-skills sweep.",
      });
    }
    try {
      return jsonResponse(JSON.parse(text) as unknown);
    } catch {
      return jsonResponse({ skills: [], note: "prune-list.json is not valid JSON" }, 200);
    }
  }

  const relPath =
    kind === "rlvr" ? "exports/rlvr-episodes.jsonl" : "exports/abstention-pairs.jsonl";
  const text = read(relPath);
  if (download) {
    return {
      status: 200,
      contentType: "application/x-ndjson",
      body: text ?? "",
      filename: kind === "rlvr" ? "rlvr-episodes.jsonl" : "abstention-pairs.jsonl",
    };
  }
  return jsonResponse(parseJsonl(text));
}

export interface SkillFileInput {
  fileName: string;
  source: string;
  bytes: number;
}

function extractLiteral(source: string, key: string): string {
  const match = source.match(new RegExp(`${key}:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
  return match ? match[1]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : "";
}

export function handleSkills(
  files: readonly SkillFileInput[],
  read: FileReader,
): ApiResponse {
  let pruneSkills: { skill: string; skill_off_pass_all: boolean; prunable: boolean }[] = [];
  const pruneText = read("exports/prune-list.json");
  if (pruneText) {
    try {
      const parsed = JSON.parse(pruneText) as {
        skills?: { skill: string; skill_off_pass_all: boolean; prunable: boolean }[];
      };
      pruneSkills = parsed.skills ?? [];
    } catch {
      pruneSkills = [];
    }
  }

  const skills = files.map((file) => {
    const name = file.fileName.replace(/\.(ts|md)$/, "").replace(/\/SKILL$/, "");
    const prune = pruneSkills.find((s) => s.skill === name);
    return {
      name,
      description: extractLiteral(file.source, "description"),
      scopePaths: extractLiteral(file.source, "scope_paths"),
      targetEvalId: extractLiteral(file.source, "target_eval_id"),
      minModelBaseline: extractLiteral(file.source, "min_model_baseline"),
      estTokens: Math.ceil(file.bytes / 4),
      passAll: prune ? prune.skill_off_pass_all : null,
      prunable: prune ? prune.prunable : null,
    };
  });
  return jsonResponse(skills);
}

export function handleState(env: {
  vercel?: string;
  disabledSkills: string[];
  modelSlug: string;
}): ApiResponse {
  return jsonResponse({
    modelSlug: env.modelSlug,
    sandbox: env.vercel
      ? "deny-all (Vercel Sandbox)"
      : "deny-all requested · local just-bash fallback (no network isolation locally)",
    disabledSkills: env.disabledSkills,
  });
}
