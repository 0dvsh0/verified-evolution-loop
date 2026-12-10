import { defineChannel, GET } from "eve/channels";
import {
  handleExports,
  handleSkills,
  handleState,
  type ApiResponse,
  type FileReader,
} from "../lib/control-room-api";
import { MODEL_SLUG } from "../lib/model-config";
import { SHIPPED_SKILLS } from "../lib/skills-registry";
// Bundled snapshots of the mined exports for deployments where the repo
// filesystem is ephemeral/absent (Vercel functions). Local/eve-start
// servers read the live files first; these are the deploy-time fallback.
import bundledRlvr from "../../exports/rlvr-episodes.jsonl?raw";
import bundledAbstention from "../../exports/abstention-pairs.jsonl?raw";
import { parseDisabledSkills } from "../lib/skill-ablation";

// Control Room data API. Routes are registered both at /api/* (spec paths;
// served by standalone eve server and the Vite dev/preview middleware in
// vite.config.ts) and under /eve/v1/control-room/* (forwarded everywhere
// per eve channel routing rules). Reads real exports/ + agent/skills files
// from the server filesystem; missing files degrade to empty collections.
async function readText(relPath: string): Promise<string | null> {
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    return await readFile(join(process.cwd(), relPath), "utf8");
  } catch {
    if (relPath === "exports/rlvr-episodes.jsonl") return bundledRlvr;
    if (relPath === "exports/abstention-pairs.jsonl") return bundledAbstention;
    return null;
  }
}

async function preloadedReader(paths: string[]): Promise<FileReader> {
  const cache = new Map<string, string | null>();
  for (const path of paths) cache.set(path, await readText(path));
  return (relPath: string) => cache.get(relPath) ?? null;
}

function toResponse(result: ApiResponse): Response {
  const headers: Record<string, string> = { "content-type": result.contentType };
  if (result.filename) {
    headers["content-disposition"] = `attachment; filename="${result.filename}"`;
  }
  return new Response(result.body, { status: result.status, headers });
}

async function exportsHandler(
  kind: "rlvr" | "abstention" | "prune-list",
  request: Request,
): Promise<Response> {
  const download = new URL(request.url).searchParams.get("download") === "1";
  const paths =
    kind === "prune-list"
      ? ["exports/prune-list.json"]
      : kind === "rlvr"
        ? ["exports/rlvr-episodes.jsonl"]
        : ["exports/abstention-pairs.jsonl"];
  const read = await preloadedReader(paths);
  return toResponse(handleExports(kind, download, read));
}

interface SkillCtx {
  describe?: () => Promise<{
    skills?: readonly { name: string; description?: string }[];
  }>;
  readSkill?: (skill: string) => Promise<Uint8Array>;
}

async function skillsHandler(ctx: SkillCtx): Promise<Response> {
  const { readdir, readFile, stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const byName = new Map<string, { fileName: string; source: string; bytes: number }>();

  // Deployment-native discovery (works where the repo fs is not present):
  // describe() lists static skills; readSkill resolves dynamic ones too.
  try {
    const described = (await ctx.describe?.())?.skills ?? [];
    const candidates = new Set<string>(described.map((s) => s.name));
    candidates.add("authz-hardening");
    for (const name of candidates) {
      try {
        const bytes = await ctx.readSkill?.(name);
        if (!bytes) continue;
        const source = new TextDecoder().decode(bytes);
        byName.set(name, { fileName: `${name}.md`, source, bytes: bytes.byteLength });
      } catch {
        // skill not resolvable in this context; fs scan below may cover it
      }
    }
  } catch {
    // fall through to fs scan
  }

  // Local-dev fallback: scan agent/skills from disk.
  const dir = join(process.cwd(), "agent", "skills");
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".md"))) {
        const name = entry.name.replace(/\.(ts|md)$/, "");
        if (byName.has(name)) continue;
        const full = join(dir, entry.name);
        const [source, info] = await Promise.all([
          readFile(full, "utf8").catch(() => ""),
          stat(full).catch(() => null),
        ]);
        byName.set(name, {
          fileName: entry.name,
          source,
          bytes: info?.size ?? source.length,
        });
      }
    }
  } catch {
    // no skills dir readable; channel discovery above may still have results
  }

  // Deployed fallback: registry compiled into the bundle (describe()
  // excludes dynamic skills; repo fs may be absent on Vercel services).
  if (byName.size === 0) {
    for (const skill of SHIPPED_SKILLS) {
      byName.set(skill.name, {
        fileName: `${skill.name}.ts`,
        source: [
          `description: "${skill.description}"`,
          `scope_paths: "${skill.scopePaths}"`,
          `target_eval_id: "${skill.targetEvalId}"`,
          `min_model_baseline: "${skill.minModelBaseline}"`,
        ].join("\n"),
        bytes: skill.estTokens * 4,
      });
    }
  }

  const read = await preloadedReader(["exports/prune-list.json"]);
  return toResponse(handleSkills([...byName.values()], read));
}

const routes = [
  GET("/api/exports/rlvr", (request) => exportsHandler("rlvr", request)),
  GET("/api/exports/abstention", (request) => exportsHandler("abstention", request)),
  GET("/api/exports/prune-list", (request) => exportsHandler("prune-list", request)),
  GET("/eve/v1/control-room/exports/rlvr", (request) => exportsHandler("rlvr", request)),
  GET("/eve/v1/control-room/exports/abstention", (request) => exportsHandler("abstention", request)),
  GET("/eve/v1/control-room/exports/prune-list", (request) => exportsHandler("prune-list", request)),
  GET("/api/skills", async (_request, ctx) => skillsHandler(ctx)),
  GET("/eve/v1/control-room/skills", async (_request, ctx) => skillsHandler(ctx)),
  GET("/api/state", async () =>
    toResponse(
      handleState({
        ...(process.env.VERCEL ? { vercel: process.env.VERCEL } : {}),
        disabledSkills: parseDisabledSkills(process.env.EVE_DISABLE_SKILLS),
        modelSlug: MODEL_SLUG,
      }),
    ),
  ),
  GET("/eve/v1/control-room/state", async () =>
    toResponse(
      handleState({
        ...(process.env.VERCEL ? { vercel: process.env.VERCEL } : {}),
        disabledSkills: parseDisabledSkills(process.env.EVE_DISABLE_SKILLS),
        modelSlug: MODEL_SLUG,
      }),
    ),
  ),
];

export default defineChannel({
  routes,
});
