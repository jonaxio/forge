import type { AutomationSchedule, CodexSandbox, ReasoningEffort } from "@forge/core";
import type { TaskCollaborationMode, TaskCollaborator } from "./tasks.js";
import type { NodeRunTraceItem } from "./workflows.js";

export type { AutomationSchedule };

export type AutomationWorkspaceMode = "direct" | "worktree";

export type AutomationFindingStatus = "open" | "acknowledged" | "snoozed" | "ignored" | "resolved";

export type AutomationFindingState = {
  automationId: string;
  key: string;
  status: AutomationFindingStatus;
  title: string;
  action: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
  snoozedUntil?: string | null;
  linkedTaskId?: string | null;
  updatedAt: string;
};

export type AutomationConfig = {
  executorType?: "local-cli" | "model-api";
  localCliPreset?: string | null;
  effort?: ReasoningEffort;
  model?: string;
  collaborationMode?: TaskCollaborationMode;
  collaborators?: TaskCollaborator[];
  authorizedWorkspace?: string;
  codexSandbox?: CodexSandbox;
  workspaceMode?: AutomationWorkspaceMode;
  tokenBudget?: number;
  name: string;
  goal: string;
  intervalMinutes: number;
  schedule?: AutomationSchedule;
  modelConfigId: string | null;
  mode: "report" | "review" | "execute";
  notify: "changes" | "always" | "never";
  timeoutMinutes?: number;
};

export type Automation = {
  id: string;
  projectId: string;
  config: AutomationConfig;
  enabled: boolean;
  nextAt: string;
};

export type AutomationFinding = {
  key: string;
  title: string;
  action: string;
  status?: "open" | "resolved";
  decision?: "dismiss" | "task" | "requirement";
  targetId?: string;
};

export type AutomationRunStep = {
  id: string;
  label: string;
  executor: string;
  role?: string | null;
  duty?: "plan" | "execute" | "review" | "propose" | "synthesize";
  status: "running" | "succeeded" | "failed" | "blocked" | "cancelled" | "skipped";
  startedAt: string;
  finishedAt?: string | null;
  output?: string;
  liveOutput?: string;
  trace?: NodeRunTraceItem[];
  traceCount?: number;
  usage?: NodeRunTraceItem["usage"];
  errorDetail?: string;
  sessionId?: string | null;
};

export type AutomationRun = {
  id: string;
  automationId: string;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "succeeded" | "partial" | "blocked" | "failed" | "cancelled";
  unread: boolean;
  result: {
    summary: string;
    findings: AutomationFinding[];
    mode: AutomationConfig["mode"];
    codexSandbox?: CodexSandbox;
    workspaceMode?: AutomationWorkspaceMode;
    worktreePath?: string;
    protectedViolationFiles?: string[];
    collaborationMode?: TaskCollaborationMode;
    routingReason?: string;
    executor?: string;
    steps?: AutomationRunStep[];
    trace?: NodeRunTraceItem[];
    traceCount?: number;
    usage?: NodeRunTraceItem["usage"];
    liveOutput?: string;
    errorDetail?: string;
    interruptedByRestart?: boolean;
    sessionId?: string | null;
    taskId?: string;
  };
};
