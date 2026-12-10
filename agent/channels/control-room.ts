import { defineChannel, GET } from "eve/channels";
import {
  handleExports,
  handleSkills,
  handleState,
  type ApiResponse,
  type FileReader,
} from "../lib/control-room-api";
import { MODEL_SLUG } from "../lib/model-config";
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

async function skillsHandler(): Promise<Response> {
  const { readdir, readFile, stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const dir = join(process.cwd(), "agent", "skills");
  const files: { fileName: string; source: string; bytes: number }[] = [];
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".md"))) {
        const full = join(dir, entry.name);
        const [source, info] = await Promise.all([
          readFile(full, "utf8").catch(() => ""),
          stat(full).catch(() => null),
        ]);
        files.push({ fileName: entry.name, source, bytes: info?.size ?? source.length });
      }
    }
  } catch {
    // no skills dir readable; empty list is honest
  }
  const read = await preloadedReader(["exports/prune-list.json"]);
  return toResponse(handleSkills(files, read));
}

const routes = [
  GET("/api/exports/rlvr", (request) => exportsHandler("rlvr", request)),
  GET("/api/exports/abstention", (request) => exportsHandler("abstention", request)),
  GET("/api/exports/prune-list", (request) => exportsHandler("prune-list", request)),
  GET("/eve/v1/control-room/exports/rlvr", (request) => exportsHandler("rlvr", request)),
  GET("/eve/v1/control-room/exports/abstention", (request) => exportsHandler("abstention", request)),
  GET("/eve/v1/control-room/exports/prune-list", (request) => exportsHandler("prune-list", request)),
  GET("/api/skills", () => skillsHandler()),
  GET("/eve/v1/control-room/skills", () => skillsHandler()),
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
