import { classifyRequest, resolveModelTier } from "@forge/core";
import type { ExecutionSettings, LocalCliQuotaMap, Project } from "@forge/sdk";
import { resolveDefaultExecutorOptionValue, type ExecutorOption } from "../settings";

export function recommendAgent(
  goal: string, project: Project | null, settings: ExecutionSettings | null,
  options: ExecutorOption[], quotas: LocalCliQuotaMap, now = Date.now()
) {
  const value = resolveDefaultExecutorOptionValue(options, project, settings);
  const baseline = options.find(option => option.value === value);
  if (!baseline || (project && project.defaultExecutorType !== baseline.executorType)) {
    return { option: undefined, reason: "unavailable" } as const;
  }
  const defaults = project?.taskDefaults;
  const team = defaults?.mode === "smart" ? defaults.collaborators ?? [] : [];
  const { complex, simple } = classifyRequest(goal);
  const objective = team[0]?.objective;
  const target = complex || objective === "quality" ? "powerful"
    : simple || objective === "speed" || objective === "cost" ? "fast" : "standard";
  const exhausted = (option: ExecutorOption) => {
    const quota = quotas[option.localCliPreset as keyof LocalCliQuotaMap];
    return quota?.windows.some(window => window.remainingPercent <= 0 &&
      window.resetsAt != null && window.resetsAt * 1000 > now);
  };
  const configs = settings?.modelConfigs ?? [];
  const baseConfig = configs.find(config => config.id === baseline.modelConfigId);
  const candidates = options.flatMap(option => {
    if (option.executorType !== baseline.executorType || exhausted(option)) return [];
    const config = configs.find(item => item.id === option.modelConfigId);
    if (!config || !baseConfig) return [];
    const member = team.find(item => item.modelConfigId === config.id);
    const recommendation = resolveModelTier(settings?.modelCatalog, {
      defaultModel: config.kind === "local-cli" ? config.localCliModel : config.modelName, defaultTier: config.tier
    });
    if (team.length) {
      if (!member || member.access === "read" || member.scope?.length ||
          (member.model && member.model !== (config.localCliModel || config.modelName)) ||
          (member.effort && member.effort !== config.effort) ||
          (member.duty && member.duty !== "execute") || member.condition === "failure" ||
          (member.condition === "risk" && !complex)) return [];
    } else if (option !== baseline) {
      if (config.modelProvider !== baseConfig.modelProvider || config.modelBaseUrl !== baseConfig.modelBaseUrl ||
          config.localCliPreset !== baseConfig.localCliPreset || config.localCliCommandOverride !== baseConfig.localCliCommandOverride ||
          config.localCliExtraArgs !== baseConfig.localCliExtraArgs || (!config.tier && !recommendation.evidence.length)) return [];
    }
    if (config.kind === "local-cli" && config.localCliPermissionMode !== baseConfig.localCliPermissionMode) return [];
    const tier = member?.tier ?? recommendation.tier;
    return [{ option, tier, explicit: member?.duty === "execute" }];
  });
  const pool = candidates.some(item => item.explicit) ? candidates.filter(item => item.explicit) : candidates;
  const matches = pool.filter(item => item.tier === target);
  const ranked = matches.length ? matches : pool;
  const chosen = ranked.find(item => item.option === baseline) ?? ranked[0];
  if (!chosen) return { option: undefined, reason: exhausted(baseline) ? "exhausted" : "unavailable" } as const;
  const reason = exhausted(baseline) ? "quota" :
    matches.length && goal.trim() && (pool.length > 1 || chosen.option !== baseline) ? target :
      chosen.option === baseline ? "default" : "team";
  return { option: chosen.option, reason } as const;
}
