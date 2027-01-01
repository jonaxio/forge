import type { ExecutionSettings, LocalCliQuotaMap, Project, TaskCollaborator } from "@forge/sdk";
import { describe, expect, it } from "vitest";
import { buildConfiguredExecutorOptions } from "../settings";
import { recommendAgent } from "./launch";

const members: TaskCollaborator[] = ["codex", "claude"].map((id, index) => ({
  id, label: id, modelConfigId: id, localCliPreset: id, executorType: "local-cli",
  tier: index ? "powerful" : "fast"
}));
const settings = {
  defaultModelConfigId: "codex",
  modelConfigs: members.map(({ id }) => ({
    id, name: id, kind: "local-cli", localCliPreset: id, configured: true,
    apiKeyConfigured: false, createdAt: "", updatedAt: ""
  }))
} as ExecutionSettings;
const options = buildConfiguredExecutorOptions(settings, []);
const quota: LocalCliQuotaMap = {
  codex: { presetId: "codex", credits: null, planType: null, fetchedAt: "",
    windows: [{ remainingPercent: 0, usedPercent: 100, resetsAt: 100, windowDurationMins: 60 }] }
};
function choose(goal: string, collaborators = members, quotas: LocalCliQuotaMap = {}, now = 0, configured = settings) {
  const project: Project = {
    id: "p", name: "TEST-测试项目", createdAt: "", updatedAt: "", artifactStorageMode: "local-only",
    dbStrategy: "sqlite", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex",
    taskDefaults: { mode: "smart", collaborators, strategy: "quick", models: [], commands: "", isolated: false }
  };
  return recommendAgent(goal, project, configured, options, quotas, now);
}

describe("requirement agent selection", () => {
  it("does not switch to a different custom CLI command based on its tier", () => {
    const configured: ExecutionSettings = {
      ...settings,
      modelConfigs: settings.modelConfigs!.map((config, index) => ({
        ...config, localCliPreset: "custom", localCliCommandOverride: "example-" + index,
        tier: index ? "powerful" : "fast"
      }))
    };
    const choices = buildConfiguredExecutorOptions(configured, []);
    expect(recommendAgent("Refactor", null, configured, choices, {}).option?.label).toBe("codex");
  });

  it("uses configured tiers independently of effort and lets the project take priority", () => {
    const configs = settings.modelConfigs!.map((config, index): typeof config => ({
      ...config, effort: index ? "high" : "low", tier: index ? "fast" : "powerful"
    }));
    const automatic = members.map(member => ({ ...member, tier: undefined }));
    const configured = { ...settings, modelConfigs: configs };
    expect(choose("Fix typo", automatic, {}, 0, configured).option?.label).toBe("claude");
    expect(choose("Fix typo", members, {}, 0, configured).option?.label).toBe("codex");
    const onlyEffort = { ...settings, modelConfigs: configs.map(config => ({ ...config, tier: undefined })) };
    expect(choose("Refactor", automatic, {}, 0, onlyEffort).option?.label).toBe("codex");
  });

  it("uses project tiers and protects complex work even with a cost preference", () => {
    const cheap = members.map(member => ({ ...member, objective: "cost" as const }));
    expect(choose("修复错别字").option?.label).toBe("codex");
    expect(choose("实现搜索", cheap).reason).toBe("fast");
    expect(choose("迁移数据库", cheap).option?.label).toBe("claude");
    expect(choose("Fix typo", members.map(member => ({ ...member, objective: "quality" }))).reason).toBe("powerful");
  });

  it("avoids exhausted quota until reset and never promotes a restricted member", () => {
    expect(choose("Fix typo", members, quota).reason).toBe("quota");
    expect(choose("Fix typo", members, quota, 100000).option?.label).toBe("codex");
    expect(choose("Fix typo", [members[0]!], quota).option).toBeUndefined();
    for (const restriction of [{ access: "read" }, { duty: "review" }, { condition: "failure" },
      { scope: ["src"] }, { model: "specific" }] as Partial<TaskCollaborator>[]) {
      expect(choose("Refactor", members.map(member => ({ ...member, ...restriction }))).option).toBeUndefined();
    }
  });
});
