import { benchmarks, modelCatalogSchema, type Benchmark, type ModelCatalog } from "@forge/core";
import { readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { diagnostic } from "../shared/diagnostics.js";
import { benchmarkSources } from "./benchmark-sources.js";
import snapshot from "./model-catalog.json" with { type: "json" };

const day = 86_400_000;
const bundled = modelCatalogSchema.parse(snapshot);
const keys = Object.keys(benchmarks) as Benchmark[];

async function download(url: string, fetcher: typeof fetch) {
  const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !response.body) throw new Error("Leaderboard unavailable");
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 12 * 1024 * 1024) throw new Error("Leaderboard too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createModelCatalog(path?: string, fetcher = fetch) {
  const current = { ...bundled };
  let nextAttempt = 0;

  function loadCache() {
    if (!path) return false;
    let changed = false;
    try {
      const cached = modelCatalogSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      for (const key of keys) {
        if (Date.parse(cached[key].updatedAt) > Date.parse(current[key].updatedAt)) {
          current[key] = cached[key];
          changed = true;
        }
      }
    } catch {
      // A missing or unreadable cache leaves the bundled snapshot usable offline.
    }
    return changed;
  }

  loadCache();
  async function refresh(leader: boolean, now = Date.now()) {
    if (!path || now < nextAttempt) return false;
    const changed = loadCache();
    if (!leader) return changed;
    const expired = (key: Benchmark) => now - Date.parse(current[key].updatedAt) >= 7 * day;
    const due = benchmarkSources.filter(source => source.keys.some(expired));
    if (!due.length) return changed;
    nextAttempt = now + day;
    const next: ModelCatalog = { ...current };
    await Promise.all(due.map(async source => {
      try {
        const results = source.parse(await download(source.url, fetcher));
        for (const key of source.keys.filter(expired)) {
          const scores = results[key];
          const board = modelCatalogSchema.shape[key].safeParse({ scores, updatedAt: new Date(now).toISOString() });
          if (!board.success || Object.keys(board.data.scores).length < Object.keys(current[key].scores).length / 2) {
            diagnostic("model-catalog.incomplete", { source: key });
            continue;
          }
          next[key] = board.data;
        }
      } catch {
        diagnostic("model-catalog.unavailable", { sources: source.keys });
      }
    }));
    if (keys.every(key => next[key] === current[key])) return changed;
    const temp = path + "." + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      await rename(temp, path);
    } catch {
      await rm(temp, { force: true }).catch(() => undefined);
      diagnostic("model-catalog.cache-failed");
    }
    Object.assign(current, next);
    return true;
  }
  return { current, refresh };
}
