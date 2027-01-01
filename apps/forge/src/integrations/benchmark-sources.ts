import type { Benchmark } from "@forge/core";
import { z } from "zod";

const rate = z.number().min(0).max(100);
const sweResults = z.object({
  leaderboards: z.array(z.object({ name: z.string(), results: z.array(z.unknown()) }))
});
const submission = z.object({
  agent: z.literal("mini-SWE-agent"), checked: z.literal(true), tags: z.array(z.string()), resolved: rate
});
const proResults = z.object({
  leaderboardTitle: z.literal("SWE-Bench Pro"),
  variants: z.array(z.object({
    key: z.string(),
    entries: z.array(z.object({ model: z.string(), score: rate, deprecated: z.boolean() }))
  }))
});
const terminalResults = z.object({
  leaderboard: z.object({ title: z.literal("Terminal-Bench 4.1") }),
  rows: z.array(z.object({
    status: z.string(),
    metadata: z.object({ model_display: z.object({ label: z.string() }), is_router: z.boolean().optional() }),
    metrics: z.object({ accuracy: rate })
  }))
});

// Read only JSON from server-rendered leaderboard props. Never run page scripts.
function embeddedData(html: string, marker: string) {
  for (const match of html.matchAll(/<script[^>]*>self\.__next_f\.push\((\[1,.*?\])\)<\/script>/gs)) {
    const chunk = z.tuple([z.literal(1), z.string()]).parse(JSON.parse(match[1]!))[1];
    for (const line of chunk.split("\n")) {
      if (!line.includes(marker)) continue;
      return JSON.parse(line.slice(line.indexOf(":") + 1)) as unknown;
    }
  }
  throw new Error("Missing leaderboard data");
}

function scores(rows: [string, number][]) {
  const result = new Map<string, number>();
  for (const [label, score] of rows) {
    const id = label.toLowerCase().split(/\s*\(/)[0]!.replace(/\*$/, "").trim().replaceAll(" ", "-")
      .replace(/^(opus|sonnet|haiku|fable)-(\d+)\.(\d+)$/, "claude-$1-$2-$3")
      .replace(/^(opus|sonnet|haiku|fable)-(\d+)$/, "claude-$1-$2")
      .replace(/^claude-(\d+(?:-\d+)?)-(opus|sonnet|haiku)/, "claude-$2-$1");
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(id)) continue;
    result.set(id, Math.max(score, result.get(id) ?? 0));
  }
  // Publish undated aliases only for snapshots that actually appear on the board.
  for (const [id, score] of [...result].sort().reverse()) {
    const alias = id.replace(/-(?:20\d{6}|20\d\d-\d\d-\d\d)$/, "");
    if (!result.has(alias)) result.set(alias, score);
  }
  return Object.fromEntries([...result].sort());
}

function parseSwe(data: string) {
  const { leaderboards } = sweResults.parse(JSON.parse(data));
  function forBoard(name: string) {
    const rows = leaderboards.find(board => board.name === name)?.results ?? [];
    return scores(rows.flatMap((row): [string, number][] => {
      const parsed = submission.safeParse(row);
      if (!parsed.success) return [];
      const tag = parsed.data.tags.find(value => value.startsWith("Model: "));
      return tag ? [[tag.slice(7), parsed.data.resolved]] : [];
    }));
  }
  return { multilingual: forBoard("Multilingual"), verified: forBoard("Verified") };
}

function parsePro(html: string) {
  const props = z.tuple([z.unknown(), z.unknown(), z.unknown(), z.object({
    children: z.tuple([z.unknown(), z.unknown(), z.unknown(), proResults])
  })]).parse(embeddedData(html, '"leaderboardTitle":"SWE-Bench Pro"'))[3].children[3];
  const rows = props.variants.find(variant => variant.key === "public")?.entries ?? [];
  return { pro: scores(rows.filter(row => !row.deprecated).map(row => [row.model, row.score])) };
}

function parseTerminal(html: string) {
  const { rows } = terminalResults.parse(embeddedData(html, '"agent_display"'));
  return { terminal: scores(rows.filter(row => row.status === "display" && !row.metadata.is_router)
    .map(row => [row.metadata.model_display.label, row.metrics.accuracy])) };
}

export const benchmarkSources: {
  keys: Benchmark[];
  url: string;
  parse: (data: string) => Partial<Record<Benchmark, Record<string, number>>>;
}[] = [
  { keys: ["pro"], url: "https://labs.scale.com/leaderboard/swe_bench_pro", parse: parsePro },
  { keys: ["terminal"], url: "https://www.tbench.ai/", parse: parseTerminal },
  {
    keys: ["multilingual", "verified"],
    url: "https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json",
    parse: parseSwe
  }
];
