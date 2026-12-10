import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { eveVite } from "eve/vite";
import { defineConfig, type Plugin } from "vite";
import {
  handleExports,
  handleSkills,
  handleState,
  type FileReader,
} from "./agent/lib/control-room-api";
import { MODEL_SLUG } from "./agent/lib/model-config";
import { parseDisabledSkills } from "./agent/lib/skill-ablation";

// Control Room data API for dev/preview: same handlers as the deployed
// agent channel (agent/channels/control-room.ts), served by Vite so the
// browser hits one origin at /api/exports/*, /api/skills, /api/state.
function syncReader(relPath: string): string | null {
  try {
    return readFileSync(join(process.cwd(), relPath), "utf8");
  } catch {
    return null;
  }
}

function skillFiles() {
  const dir = join(process.cwd(), "agent", "skills");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith(".ts") || e.name.endsWith(".md")))
      .map((e) => {
        const full = join(dir, e.name);
        const source = syncReader(`agent/skills/${e.name}`) ?? "";
        let bytes = source.length;
        try {
          bytes = statSync(full).size;
        } catch {
          // keep length fallback
        }
        return { fileName: e.name, source, bytes };
      });
  } catch {
    return [];
  }
}

function controlRoomApi(): Plugin {
  const middleware = (req: unknown, res: unknown, next: () => void) => {
    const request = req as { url?: string; method?: string };
    const response = res as {
      statusCode: number;
      setHeader: (name: string, value: string) => void;
      end: (body: string) => void;
    };
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    const download = url.searchParams.get("download") === "1";
    const reader: FileReader = syncReader;

    let result: ReturnType<typeof handleState> | null = null;
    if (path === "/api/exports/rlvr") result = handleExports("rlvr", download, reader);
    else if (path === "/api/exports/abstention") result = handleExports("abstention", download, reader);
    else if (path === "/api/exports/prune-list") result = handleExports("prune-list", download, reader);
    else if (path === "/api/skills") result = handleSkills(skillFiles(), reader);
    else if (path === "/api/state") {
      result = handleState({
        ...(process.env.VERCEL ? { vercel: process.env.VERCEL } : {}),
        disabledSkills: parseDisabledSkills(process.env.EVE_DISABLE_SKILLS),
        modelSlug: MODEL_SLUG,
      });
    }
    if (!result) {
      next();
      return;
    }
    response.statusCode = result.status;
    response.setHeader("content-type", result.contentType);
    if (result.filename) {
      response.setHeader("content-disposition", `attachment; filename="${result.filename}"`);
    }
    response.end(result.body);
  };
  return {
    name: "control-room-api",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

// Control Room UI: eveVite() starts/proxies the eve agent (agent/ at this
// root) so the browser talks only to the Vite origin at /eve/v1/*.
export default defineConfig({
  plugins: [react(), eveVite(), controlRoomApi()],
  server: { port: 5173, host: "127.0.0.1" },
});
