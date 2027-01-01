import { getLocalCliPreset, planParallelAnalysis, resolveModelTier, supportsReasoningEffort } from "@forge/core";
import { useMemo } from "react";
import type {
  Task,
  DetectedLocalCli,
  ExecutionSettings,
  ExecutorType,
  ReasoningEffort,
  TaskCollaborator
} from "@forge/sdk";

export type ModelChoice = {
  id: string;
  label: string;
  sublabel: string;
  executorType: ExecutorType;
  localCliPreset?: string | null;
  localCliCommandOverride?: string;
  isDefault?: boolean;
  defaultEffort?: ReasoningEffort;
  defaultTier?: TaskCollaborator["tier"];
  modelCatalog?: ExecutionSettings["modelCatalog"];
  supportsEffort?: boolean;
  modelProvider?: ExecutionSettings["modelProvider"];
  modelConfigId?: string | null;
  ready: boolean;
  defaultModel?: string;
  supportsModel?: boolean;
};

export function getChoiceIdFromTask(task: Task): string {
  if (task.executorType === "local-cli") {
    return `local-cli:${task.localCliPreset || "claude"}`;
  }
  return "model-api";
}

export function choiceId(member: TaskCollaborator): string {
  return member.modelConfigId ? `model-config:${member.modelConfigId}` :
    member.executorType === "local-cli" ? `local-cli:${member.localCliPreset || "custom"}` : "model-api";
}

export function memberRecommendation(member: TaskCollaborator, choice?: ModelChoice) {
  return resolveModelTier(choice?.modelCatalog, choice ?? {}, member.model);
}

export function previewAnalysis(goal: string, strategy: string, members: TaskCollaborator[], choices: ModelChoice[]) {
  return planParallelAnalysis(goal, strategy, members.map(member => {
    const choice = findModelChoice(choices, choiceId(member));
    return { ...member, model: member.model?.trim() || choice?.defaultModel,
      tier: member.tier ?? memberRecommendation(member, choice).tier };
  }));
}

export function newMember(choice: ModelChoice, members: TaskCollaborator[]): TaskCollaborator {
  let id = choice.id;
  for (let i = 2; members.some(item => item.id === id); i++) id = `${choice.id}:${i}`;
  return {
    id, label: choice.label, executorType: choice.executorType,
    localCliPreset: choice.localCliPreset ?? null,
    ...(choice.modelConfigId ? { modelConfigId: choice.modelConfigId } : {}),
    role: null
  };
}

export function findModelChoice(modelChoices: ModelChoice[], id: string): ModelChoice | undefined {
  const exact = modelChoices.find((choice) => choice.id === id);
  if (exact) {
    return exact;
  }
  if (id.startsWith("local-cli:")) {
    const preset = id.slice("local-cli:".length);
    return (
      modelChoices.find(
        (choice) => choice.executorType === "local-cli" && choice.localCliPreset === preset && choice.isDefault
      ) ??
      modelChoices.find(
        (choice) => choice.executorType === "local-cli" && choice.localCliPreset === preset
      )
    );
  }
  if (id === "model-api") {
    return modelChoices.find((choice) => choice.executorType === "model-api");
  }
  return undefined;
}

export function useTaskModels(
  executionSettings: ExecutionSettings | null,
  localClis: DetectedLocalCli[],
  isZh: boolean
) {
  const modelChoices = useMemo<ModelChoice[]>(() => {
    const choices: ModelChoice[] = [];
    const cliById = new Map(localClis.map((cli) => [cli.id, cli]));

    for (const config of executionSettings?.modelConfigs ?? []) {
      const defaults = { defaultEffort: config.effort, defaultTier: config.tier, modelCatalog: executionSettings?.modelCatalog };
      if (config.kind === "local-cli") {
        const preset = config.localCliPreset || "custom";
        const cliInfo = cliById.get(preset as DetectedLocalCli["id"]);
        const commandOverride = config.localCliCommandOverride?.trim() || undefined;
        choices.push({
          ...defaults,
          executorType: "local-cli",
          id: `model-config:${config.id}`,
          isDefault: config.id === executionSettings?.defaultModelConfigId,
          label: config.name,
          localCliCommandOverride: commandOverride,
          localCliPreset: preset,
          defaultModel: config.localCliModel,
          supportsEffort: supportsReasoningEffort({ executorType: "local-cli", localCliPreset: preset }),
          supportsModel: cliInfo?.supportsModelFlag ?? getLocalCliPreset(preset)?.supportsModelFlag,
          modelConfigId: config.id,
          ready: Boolean(commandOverride || (preset !== "custom" && cliInfo?.installed)),
          sublabel:
            config.localCliModel ||
            cliInfo?.version ||
            commandOverride ||
            preset
        });
      } else {
        choices.push({
          ...defaults,
          executorType: "model-api",
          id: `model-config:${config.id}`,
          isDefault: config.id === executionSettings?.defaultModelConfigId,
          label: config.name,
          modelProvider: config.modelProvider,
          defaultModel: config.modelName,
          supportsEffort: supportsReasoningEffort({
            executorType: "model-api",
            modelProvider: config.modelProvider
          }),
          modelConfigId: config.id,
          ready: config.configured,
          sublabel: config.configured
            ? config.modelName || config.modelProvider || "Model API"
            : isZh
              ? "未配置 Key"
              : "API Key required"
        });
      }
    }

    return choices;
  }, [executionSettings, isZh, localClis]);

  function buildCollaboratorsPayload(choiceIds: string[], roles: Record<string, string> = {}): TaskCollaborator[] {
    return choiceIds
      .map((id) => findModelChoice(modelChoices, id))
      .filter((choice): choice is ModelChoice => Boolean(choice))
      .map((choice) => ({
        executorType: choice.executorType,
        id: choice.id,
        label: choice.label,
        localCliPreset: choice.localCliPreset ?? null,
        ...(choice.modelConfigId ? { modelConfigId: choice.modelConfigId } : {}),
        role: roles[choice.id]?.trim() || null
      }));
  }
  return { modelChoices, buildCollaboratorsPayload };
}
