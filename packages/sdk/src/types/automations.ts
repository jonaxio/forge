import type { AutomationSchedule, CodexSandbox, ReasoningEffort } from "@forge/core";
import type { TaskCollaborationMode, TaskCollaborator } from "./tasks.js";
import type { NodeRunTraceItem } from "./workflows.js";

export type { AutomationSchedule };

export type AutomationConfig = {
  executorType?: "local-cli" | "model-api";
  localCliPreset?: string | null;
  effort?: ReasoningEffort;
  model?: string;
  collaborationMode?: TaskCollaborationMode;
  collaborators?: TaskCollaborator[];
  authorizedWorkspace?: string;
  codexSandbox?: CodexSandbox;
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
    collaborationMode?: TaskCollaborationMode;
    routingReason?: string;
    executor?: string;
    steps?: AutomationRunStep[];
    trace?: NodeRunTraceItem[];
    liveOutput?: string;
    errorDetail?: string;
    sessionId?: string | null;
    taskId?: string;
  };
};
