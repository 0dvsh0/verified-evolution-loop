import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import {
  abstentionPairSchema,
  candidateEpisodeFor,
  candidatePairFor,
  dedupeById,
  parseAuditRecords,
  rlvrEpisodeSchema,
  selectInformativeRecords,
  toJsonl,
  type AbstentionPair,
  type RlvrEpisode,
} from "../lib/dataset-exporter";

// Module C miner tool. Reads the persisted audit trail, builds candidates
// deterministically in code, lets the hidden trace-curator enrich/filter,
// re-validates every row against the §4 schemas, and writes the JSONL
// exports. No HITL anywhere: safe for the nightly schedule (Module C.1).

const curatorOutputSchema = z.object({
  episodes: z.array(rlvrEpisodeSchema),
  pairs: z.array(abstentionPairSchema),
});

async function readAuditStep(): Promise<{ text: string }> {
  "use step";
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const text = await readFile(join(process.cwd(), "exports", "audit-trail.jsonl"), "utf8");
    return { text };
  } catch {
    return { text: "" };
  }
}

async function writeExportsStep(args: {
  episodesJsonl: string;
  pairsJsonl: string;
}): Promise<{ written: boolean; files: string[] }> {
  "use step";
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "exports");
    await mkdir(dir, { recursive: true });
    const episodesPath = join(dir, "rlvr-episodes.jsonl");
    const pairsPath = join(dir, "abstention-pairs.jsonl");
    await writeFile(episodesPath, args.episodesJsonl, "utf8");
    await writeFile(pairsPath, args.pairsJsonl, "utf8");
    return { written: true, files: [episodesPath, pairsPath] };
  } catch {
    return { written: false, files: [] };
  }
}

function parseCuratorReply(
  reply: string | undefined,
): { episodes: unknown[]; pairs: unknown[] } | null {
  if (!reply) return null;
  try {
    const parsed: unknown = JSON.parse(reply);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as { episodes?: unknown; pairs?: unknown };
    return {
      episodes: Array.isArray(record.episodes) ? record.episodes : [],
      pairs: Array.isArray(record.pairs) ? record.pairs : [],
    };
  } catch {
    return null;
  }
}

export default defineWorkflowTool({
  description:
    "Nightly trace miner: reads the structured audit trail, selects informative episodes and abstention decision points, curates them, validates against the dataset schemas, and writes exports/rlvr-episodes.jsonl and exports/abstention-pairs.jsonl. Read/export only; never mutate agent state.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    "use workflow";
    const { text } = await readAuditStep();
    const records = parseAuditRecords(text);
    if (records.length === 0) {
      return { outcome: "no_records", records: 0 };
    }

    const { episodeRecords, abstentionRecords } = selectInformativeRecords(records);
    const candidates = {
      episodes: episodeRecords.map((record) => candidateEpisodeFor(records, record)),
      pairs: abstentionRecords.map((record) => candidatePairFor(record)),
    };
    if (candidates.episodes.length === 0 && candidates.pairs.length === 0) {
      return {
        outcome: "no_candidates",
        records: records.length,
        episodes: 0,
        pairs: 0,
      };
    }

    let rawEpisodes: unknown[] = candidates.episodes;
    let rawPairs: unknown[] = candidates.pairs;
    try {
      const response = await ctx.agent("trace-curator").send(JSON.stringify(candidates), {
        outputSchema: curatorOutputSchema,
        signal: ctx.abortSignal,
      });
      const result = await response.result();
      const curated =
        result.data ?? parseCuratorReply(result.reply);
      if (curated) {
        rawEpisodes = curated.episodes;
        rawPairs = curated.pairs;
      }
    } catch {
      // Curator unavailable: fall back to the deterministic skeletons.
    }

    const episodes: RlvrEpisode[] = [];
    const pairs: AbstentionPair[] = [];
    let dropped = 0;
    for (const row of rawEpisodes) {
      const parsed = rlvrEpisodeSchema.safeParse(row);
      if (parsed.success) episodes.push(parsed.data);
      else dropped++;
    }
    for (const row of rawPairs) {
      const parsed = abstentionPairSchema.safeParse(row);
      if (parsed.success) pairs.push(parsed.data);
      else dropped++;
    }

    const dedupedEpisodes = dedupeById(episodes, "episode_id");
    const dedupedPairs = dedupeById(pairs, "pair_id");
    dropped += episodes.length - dedupedEpisodes.length;
    dropped += pairs.length - dedupedPairs.length;

    const written = await writeExportsStep({
      episodesJsonl: toJsonl(dedupedEpisodes),
      pairsJsonl: toJsonl(dedupedPairs),
    });

    return {
      outcome: written.written ? "exported" : "export_ready",
      records: records.length,
      candidates: {
        episodes: candidates.episodes.length,
        pairs: candidates.pairs.length,
      },
      episodes: dedupedEpisodes.length,
      pairs: dedupedPairs.length,
      dropped,
      files: written.files,
    };
  },
});
