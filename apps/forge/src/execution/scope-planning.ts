import { getLocalCliPreset, inferParallelScopes, type LocalCliPresetId } from "@forge/core";
import type { ExecutionSettings, TaskCollaborator } from "@forge/db";
import { generateText, Output } from "ai";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { validateParallelScopes } from "../orchestration/parallel-workspaces.js";
import type { ExecutorAssignment } from "../orchestration/workflow-runner-types.js";
import { getErrorMessage } from "../shared/errors.js";
import { extractFirstJsonObject } from "./planning.js";
import {
  createPlanningLanguageModel,
  isModelConfigured,
  resolveSettingsForExecutor,
  type LocalCliPromptExecutor
} from "./providers.js";
import { readOnlyArgs } from "./workflow-executor.js";

const SKIPPED_LAYOUT_ENTRIES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".forge",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage"
]);

export const parallelScopeAssignmentSchema = z.object({
  memberIndex: z.number().int().min(0),
  scope: z.array(z.string().trim().min(1).max(1024)).min(1).max(16),
  subtask: z.string().trim().max(1000).default("")
});

export const parallelScopePlanSchema = z.object({
  parallelizable: z.boolean(),
  reason: z.string().trim().min(1).max(1000),
  assignments: z.array(parallelScopeAssignmentSchema).default([])
});

export type ParallelScopeAssignment = z.infer<typeof parallelScopeAssignmentSchema>;
export type ParallelScopePlan = z.infer<typeof parallelScopePlanSchema>;

export type ParallelScopeMemberInput = {
  collaborator: Pick<TaskCollaborator, "label" | "role">;
  executor: ExecutorAssignment;
};

export type ParallelScopePlanner = (input: {
  goal: string;
  members: ParallelScopeMemberInput[];
  plannerExecutor?: ExecutorAssignment;
  settings: ExecutionSettings;
  workspacePath?: string | null;
}) => Promise<ParallelScopePlan>;

export function collectWorkspaceLayout(workspacePath: string | null | undefined, maxEntries = 140): string[] {
  const root = workspacePath?.trim();
  if (!root) return [];
  const entries: string[] = [];

  function scan(dir: string, prefix: string, depth: number) {
    if (entries.length >= maxEntries) return;
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    list.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const item of list) {
      if (entries.length >= maxEntries) break;
      if (SKIPPED_LAYOUT_ENTRIES.has(item.name)) continue;
      if (item.name.startsWith(".") && item.name !== ".github" && item.name !== ".forge") continue;
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        entries.push(`${rel}/`);
        if (depth < 2) scan(join(dir, item.name), rel, depth + 1);
      } else if (item.isFile()) {
        entries.push(rel);
      }
    }
  }

  scan(root, "", 1);
  return entries;
}

function canPlanReadOnly(settings: ExecutionSettings, executor: ExecutorAssignment): boolean {
  if (executor.executorType === "model-api") {
    return isModelConfigured(resolveSettingsForExecutor(settings, executor));
  }
  return Boolean(getLocalCliPreset(executor.localCliPreset)?.readOnlyArgs);
}

export function pickScopePlannerExecutor(
  settings: ExecutionSettings,
  members: ParallelScopeMemberInput[],
  fallback?: ExecutorAssignment
): ExecutorAssignment {
  const fromMembers = members.find((entry) => canPlanReadOnly(settings, entry.executor))?.executor;
  if (fromMembers) return fromMembers;
  if (fallback && canPlanReadOnly(settings, fallback)) return fallback;

  for (const config of settings.modelConfigs) {
    const candidate: ExecutorAssignment =
      config.kind === "local-cli"
        ? {
            executorLabel: `Local CLI · ${config.name}`,
            executorType: "local-cli",
            localCliPreset: config.localCliPreset?.trim() || "custom",
            modelConfigId: config.id
          }
        : {
            executorLabel: `Model API · ${config.name}`,
            executorType: "model-api",
            modelConfigId: config.id
          };
    if (canPlanReadOnly(settings, candidate)) return candidate;
  }

  throw new Error(
    "Automatic scope planning requires a Model API or a Local CLI with read-only support."
  );
}

function normalizeScopePath(raw: string): string {
  return raw
    .trim()
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

function validateAndNormalizePlan(
  plan: ParallelScopePlan,
  memberCount: number
): ParallelScopePlan {
  if (!plan.parallelizable) {
    return {
      parallelizable: false,
      reason: plan.reason,
      assignments: []
    };
  }

  if (plan.assignments.length !== memberCount) {
    throw new Error(`Expected ${memberCount} scope assignments, received ${plan.assignments.length}.`);
  }

  const byIndex = new Map<number, ParallelScopeAssignment>();
  for (const assignment of plan.assignments) {
    if (assignment.memberIndex < 0 || assignment.memberIndex >= memberCount) {
      throw new Error(`Invalid memberIndex ${assignment.memberIndex}.`);
    }
    if (byIndex.has(assignment.memberIndex)) {
      throw new Error(`Duplicate assignment for memberIndex ${assignment.memberIndex}.`);
    }
    const scope = [...new Set(assignment.scope.map(normalizeScopePath).filter(Boolean))];
    if (!scope.length) {
      throw new Error(`Member ${assignment.memberIndex} needs at least one repository-relative path.`);
    }
    byIndex.set(assignment.memberIndex, {
      memberIndex: assignment.memberIndex,
      scope,
      subtask: assignment.subtask.trim()
    });
  }

  const ordered = Array.from({ length: memberCount }, (_, index) => {
    const item = byIndex.get(index);
    if (!item) throw new Error(`Missing assignment for memberIndex ${index}.`);
    return item;
  });

  validateParallelScopes(
    ordered.map((item, index) => ({
      nodeId: `worker-${index + 1}`,
      paths: item.scope
    }))
  );

  return {
    parallelizable: true,
    reason: plan.reason,
    assignments: ordered
  };
}

function buildScopePlanningPrompt(input: {
  goal: string;
  members: ParallelScopeMemberInput[];
  workspaceLayout: string[];
  validationFeedback?: string;
}) {
  const system = [
    "You partition a software engineering goal across parallel coding agents working in isolated Git worktrees.",
    "Read-only planning only: NEVER modify files or run mutating commands.",
    "Assign every member (memberIndex 0..N-1) at least one concrete repository-relative file or directory path in scope without globs, leading ./, or trailing /.",
    "Paths across different members MUST NOT overlap (no identical path and no parent/child directory overlap).",
    "Prefer narrow directories or files that match the workspace layout. Include relevant test paths with the owning worker when appropriate.",
    "If the goal requires tightly coupled edits to the same files or strict sequential handoff where non-overlapping scopes are impossible, set parallelizable to false and explain briefly in reason.",
    "Return concise subtask instructions per member in the same language as the goal."
  ].join(" ");

  const prompt = JSON.stringify({
    goal: input.goal,
    members: input.members.map((entry, index) => ({
      memberIndex: index,
      label: entry.collaborator.label,
      roleHint: entry.collaborator.role?.trim() || undefined
    })),
    ...(input.workspaceLayout.length ? { workspaceLayout: input.workspaceLayout } : {}),
    ...(input.validationFeedback
      ? { previousAttemptError: input.validationFeedback }
      : {})
  });

  return { system, prompt };
}

async function runScopePlannerOnce(
  input: {
    executor: ExecutorAssignment;
    goal: string;
    members: ParallelScopeMemberInput[];
    settings: ExecutionSettings;
    validationFeedback?: string;
    workspaceLayout: string[];
    workspacePath?: string | null;
  },
  runLocalCli: LocalCliPromptExecutor
): Promise<ParallelScopePlan> {
  const effectiveSettings = resolveSettingsForExecutor(input.settings, input.executor);
  const { system, prompt } = buildScopePlanningPrompt(input);

  if (input.executor.executorType === "local-cli") {
    const presetId = (input.executor.localCliPreset ||
      effectiveSettings.defaultLocalCliPreset ||
      "custom") as LocalCliPresetId;
    const jsonInstruction = [
      system,
      'Return ONLY a valid JSON object matching {"parallelizable":true,"reason":"...","assignments":[{"memberIndex":0,"scope":["path/a"],"subtask":"..."}]} or {"parallelizable":false,"reason":"...","assignments":[]}. Do not wrap with extra commentary.'
    ].join(" ");
    const result = await runLocalCli({
      cwd: input.workspacePath ?? undefined,
      extraArgs: readOnlyArgs(presetId),
      model: effectiveSettings.localCliModel || undefined,
      permissionMode: "default",
      presetId,
      prompt,
      sessionTitle: "并行目录划分",
      systemPrompt: jsonInstruction,
      timeoutMs: Math.min(180, Math.max(30, effectiveSettings.nodeTimeoutSeconds)) * 1000
    });
    const parsedJson = extractFirstJsonObject(result.stdout);
    if (!parsedJson) {
      throw new Error("Local CLI scope planner did not return valid JSON.");
    }
    return parallelScopePlanSchema.parse(JSON.parse(parsedJson));
  }

  const { output } = await generateText({
    model: createPlanningLanguageModel(effectiveSettings),
    output: Output.object({
      description: "Non-overlapping repository scopes for parallel development workers.",
      name: "forgeParallelScopePlan",
      schema: parallelScopePlanSchema
    }),
    prompt,
    system,
    temperature: 0.1
  });

  return parallelScopePlanSchema.parse(output);
}

export async function planParallelScopesWithExecutor(
  input: Parameters<ParallelScopePlanner>[0],
  runLocalCli: LocalCliPromptExecutor
): Promise<ParallelScopePlan> {
  if (input.members.length < 2) {
    throw new Error("Parallel development requires at least two agents.");
  }

  const inferred = inferParallelScopes(input.goal, input.members.length);
  if (inferred) {
    return validateAndNormalizePlan(
      {
        parallelizable: true,
        reason: "Detected independent paths directly from the task goal.",
        assignments: inferred.map((scope, index) => ({
          memberIndex: index,
          scope,
          subtask: input.members[index]?.collaborator.role?.trim() || ""
        }))
      },
      input.members.length
    );
  }

  const executor = pickScopePlannerExecutor(input.settings, input.members, input.plannerExecutor);
  const workspaceLayout = collectWorkspaceLayout(input.workspacePath);

  let validationFeedback: string | undefined;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const raw = await runScopePlannerOnce(
      {
        executor,
        goal: input.goal,
        members: input.members,
        settings: input.settings,
        validationFeedback,
        workspaceLayout,
        workspacePath: input.workspacePath
      },
      runLocalCli
    );
    try {
      return validateAndNormalizePlan(raw, input.members.length);
    } catch (error) {
      validationFeedback = getErrorMessage(error);
      if (attempt === 2) {
        return {
          parallelizable: false,
          reason: `Could not partition non-overlapping paths automatically: ${validationFeedback}`,
          assignments: []
        };
      }
    }
  }

  return {
    parallelizable: false,
    reason: "Could not partition non-overlapping paths automatically.",
    assignments: []
  };
}
