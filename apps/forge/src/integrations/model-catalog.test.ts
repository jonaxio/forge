import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { benchmarkSources } from "./benchmark-sources.js";
import { createModelCatalog } from "./model-catalog.js";

function page(data: unknown) {
  const payload = JSON.stringify([1, "27:" + JSON.stringify(data) + "\n"]);
  return `<script>self.__next_f.push(${payload})</script>`;
}

describe("model benchmark updates", () => {
  it("reads checked single-agent scores and skips routers and private results", () => {
    const [pro, terminal, swe] = benchmarkSources;
    const entry = { score: 52, model: "gpt-5.4 (xHigh)*", deprecated: false };
    const variants = [{ key: "public", entries: [entry, { ...entry, model: "old", deprecated: true }] },
      { key: "private", entries: [{ ...entry, score: 75 }] }];
    expect(pro!.parse(page(["$", "div", null, {
      children: ["$", "$L", null, { leaderboardTitle: "SWE-Bench Pro", variants }]
    }]))).toEqual({ pro: { "gpt-5.4": 52 } });
    const row = { status: "display", metadata: { model_display: { label: "Opus 4.6" }, agent_display: {} },
      metrics: { accuracy: 57 } };
    const data = { leaderboard: { title: "Terminal-Bench 4.1" },
      rows: [row, { ...row, metadata: { ...row.metadata, is_router: true }, metrics: { accuracy: 99 } }] };
    expect(terminal!.parse(page(data))).toEqual({ terminal: { "claude-opus-4-6": 57 } });
    expect(() => terminal!.parse(page({ ...data, leaderboard: { title: "Unknown" } }))).toThrow();
    const result = { agent: "mini-SWE-agent", checked: true, tags: ["Model: gpt-5-mini-2025-08-07"], resolved: 40 };
    expect(swe!.parse(JSON.stringify({ leaderboards: [{ name: "Multilingual", results: [
      result, { ...result, checked: false, resolved: 98 }, { ...result, agent: "other", resolved: 99 }
    ] }] }))).toEqual({ multilingual: { "gpt-5-mini-2025-08-07": 40, "gpt-5-mini": 40 }, verified: {} });
  });

  it("refreshes weekly on the leader, retaining last good data across outages and restarts", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "forge-catalog-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const path = join(root, "scores.json");
    await writeFile(path, "invalid");
    const results = Array.from({ length: 40 }, (_, i) => ({
      agent: "mini-SWE-agent", checked: true, tags: ["Model: example-" + i], resolved: 71
    }));
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("scale.com")) return new Response("<html/>");
      if (String(url).includes("tbench")) throw new Error("offline");
      return Response.json({ leaderboards: ["Multilingual", "Verified"].map(name => ({ name, results })) });
    });
    const catalog = createModelCatalog(path, fetcher);
    const before = structuredClone(catalog.current);
    const day = 86_400_000;
    const start = Date.parse(before.multilingual.updatedAt);
    expect(await catalog.refresh(true, start + 6 * day)).toBe(false);
    expect(await catalog.refresh(false, start + 8 * day)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await catalog.refresh(true, start + 8 * day)).toBe(true);
    expect(catalog.current.terminal).toEqual(before.terminal);
    expect(catalog.current.pro).toEqual(before.pro);
    expect(catalog.current.multilingual.scores["example-1"]).toBe(71);
    expect(await catalog.refresh(true, start + 8 * day)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const restarted = createModelCatalog(path, fetcher);
    expect(restarted.current).toEqual(catalog.current);
    expect(await restarted.refresh(true, start + 9 * day)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(await restarted.refresh(true, start + 15 * day)).toBe(true);
  });
});
