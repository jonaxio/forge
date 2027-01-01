import { describe, expect, it } from "vitest";
import { planParallelAnalysis } from "./parallel-analysis.js";

const goal = "分析最近100个房间的游玩情况，分析出有什么bug或者可优化点";
const agy = { executorType: "local-cli", localCliPreset: "agy", tier: "standard" } as const;
const codex = { executorType: "local-cli", localCliPreset: "codex", tier: "powerful" } as const;

describe("parallel analysis", () => {
  it("splits sample and source investigation even for equally ranked candidates", () => {
    expect(planParallelAnalysis(goal, "quick", [agy, codex])).toEqual({ evidence: 0, diagnosis: 1, synthesis: 1 });
    expect(planParallelAnalysis(goal, "analysis", [agy, codex])).toEqual({ evidence: 1, diagnosis: 0, synthesis: 1 });
    expect(planParallelAnalysis("查看近期数据库日志和源码，排查异常，不要修改代码", "analysis", [agy, codex])).toBeDefined();
    expect(planParallelAnalysis("Analyze logs and source code for failures", "quick",
      [{ ...agy, objective: "speed" }, { ...codex, tier: "standard" }])).toEqual({ evidence: 0, diagnosis: 1, synthesis: 1 });
    expect(planParallelAnalysis("Analyze errors in the last 50 sessions", "analysis",
      [{ ...codex, model: "a" }, { ...codex, model: "b" }])).toBeDefined();
  });

  it("keeps ordinary, mixed, gated and fixed work on the configured route", () => {
    for (const text of ["分析报错 500", "Analyze 500 requests", "分析这个文件的 bug", goal + "，然后修复", "修改文案"]) {
      expect(planParallelAnalysis(text, "quick", [agy, codex])).toBeUndefined();
    }
    for (const strategy of ["loop", "plan", "pair"]) {
      expect(planParallelAnalysis(goal, strategy, [agy, codex])).toBeUndefined();
    }
    for (const member of [{ ...agy, objective: "cost" }, { ...agy, objective: "quality" }, { ...agy, duty: "review" },
      { ...agy, condition: "failure" }, { ...agy, role: "custom" }, { ...agy, localCliPreset: "custom" }, codex] as const) {
      expect(planParallelAnalysis(goal, "quick", [member, codex])).toBeUndefined();
    }
    expect(planParallelAnalysis(goal, "analysis", [{ ...agy, model: "same" }, { ...codex, model: "same" }])).toBeUndefined();
    expect(planParallelAnalysis(goal, "quick", [agy])).toBeUndefined();
  });
});
