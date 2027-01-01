import { getLocalCliPreset } from "@forge/core";
import type {
  AutomationConfig,
  ExecutionSettings,
  Project,
  TaskCollaborationMode,
  TaskCollaborator
} from "@forge/db";
import { fixedHandoff, resolveTeamMode } from "./collaboration.js";
import type { ExecutorResolver } from "./executors.js";
import type { ExecutorAssignment } from "./workflow-runner-types.js";

export type ResolvedAutomationMember = {
  collaborator: TaskCollaborator;
  executor: ExecutorAssignment;
};

export type ResolvedAutomationTeam = {
  collaborationMode: TaskCollaborationMode;
  members: ResolvedAutomationMember[];
  executorLabel: string;
};

function formatTeamLabel(
  members: ResolvedAutomationMember[],
  mode: TaskCollaborationMode
): string {
  if (members.length <= 1) {
    return members[0]?.executor.executorLabel ?? "";
  }
  const sep = mode === "sequential" ? " → " : mode === "parallel" ? " ∥ " : " · ";
  return members.map((member) => member.collaborator.label).join(sep);
}

export type AutomationCollaboratorInput = Omit<TaskCollaborator, "id" | "label"> & {
  id?: string;
  label?: string;
};

export type AutomationTeamConfigInput = Pick<
  AutomationConfig,
  "executorType" | "localCliPreset" | "effort" | "model" | "modelConfigId" | "mode" | "collaborationMode"
> & {
  collaborators?: AutomationCollaboratorInput[];
};

export async function resolveAutomationTeam(
  resolver: Pick<ExecutorResolver, "getExecutorAssignment" | "resolveTaskCollaborators">,
  settings: ExecutionSettings,
  config: AutomationTeamConfigInput,
  project: Pick<Project, "defaultExecutorType" | "defaultLocalCliPreset">
): Promise<ResolvedAutomationTeam> {
  if (config.collaborators && config.collaborators.length > 0) {
    for (const member of config.collaborators) {
      if (member.modelConfigId && !settings.modelConfigs.some((m) => m.id === member.modelConfigId)) {
        throw new Error("Model no longer available");
      }
    }
    const members = await resolver.resolveTaskCollaborators(
      settings,
      config.collaborators,
      config,
      project,
      config.collaborationMode
    );
    const strategy = config.mode === "execute" ? "quick" : "analysis";
    const collaborationMode = resolveTeamMode(config.collaborationMode, members, strategy);
    if (collaborationMode === "development") {
      throw new Error("Parallel development mode is not supported for automations.");
    }
    return {
      collaborationMode,
      members,
      executorLabel: formatTeamLabel(members, collaborationMode)
    };
  }

  if (config.modelConfigId && !settings.modelConfigs.some((m) => m.id === config.modelConfigId)) {
    throw new Error("Model no longer available");
  }
  const [single] = await resolver.resolveTaskCollaborators(settings, undefined, config, project);
  const members = single ? [single] : [];
  return {
    collaborationMode: "single",
    members,
    executorLabel: formatTeamLabel(members, "single")
  };
}

export function memberCanWriteInAutomation(
  config: Pick<AutomationConfig, "mode">,
  collaborationMode: TaskCollaborationMode,
  member: ResolvedAutomationMember,
  index: number
): boolean {
  if (config.mode !== "execute") return false;
  if (member.executor.executorType !== "local-cli") return false;
  if (member.collaborator.access === "read") return false;
  if (member.collaborator.duty === "plan" || member.collaborator.duty === "review") return false;
  if (collaborationMode === "parallel" && index !== 0) return false;
  return true;
}

export function teamUsesLocalCli(team: ResolvedAutomationTeam): boolean {
  return team.members.some((member) => member.executor.executorType === "local-cli");
}

export function allTeamLocalClisValid(team: ResolvedAutomationTeam): boolean {
  return team.members.every(
    (member) =>
      member.executor.executorType !== "local-cli" ||
      Boolean(getLocalCliPreset(member.executor.localCliPreset))
  );
}

export function hasWritableLocalCli(
  config: Pick<AutomationConfig, "mode">,
  team: ResolvedAutomationTeam
): boolean {
  if (config.mode !== "execute" || team.members.length === 0) return false;
  const isWritableCli = (member: ResolvedAutomationMember, index: number) =>
    memberCanWriteInAutomation(config, team.collaborationMode, member, index) &&
    Boolean(getLocalCliPreset(member.executor.localCliPreset));

  if (team.collaborationMode === "parallel") {
    return isWritableCli(team.members[0]!, 0);
  }
  if (team.collaborationMode === "smart") {
    return team.members.some(
      (member, index) =>
        (!member.collaborator.duty || member.collaborator.duty === "execute") &&
        !member.collaborator.condition &&
        isWritableCli(member, index)
    );
  }
  const handoff = team.collaborationMode === "sequential" ? fixedHandoff(team.members) : undefined;
  if (handoff) {
    const execIndex = team.members.indexOf(handoff.primary);
    return execIndex >= 0 && isWritableCli(handoff.primary, execIndex);
  }
  return team.members.some((member, index) => isWritableCli(member, index));
}

export function effectiveCodexSandboxForTeam(
  config: Pick<AutomationConfig, "mode" | "codexSandbox">,
  team: ResolvedAutomationTeam
): AutomationConfig["codexSandbox"] {
  if (config.mode !== "execute") return undefined;
  const usesWritableCodex = team.members.some(
    (member, index) =>
      memberCanWriteInAutomation(config, team.collaborationMode, member, index) &&
      member.executor.localCliPreset === "codex"
  );
  if (!usesWritableCodex) return undefined;
  // A saved authorization without an explicit sandbox only covers workspace writes.
  return config.codexSandbox ?? "workspace-write";
}
