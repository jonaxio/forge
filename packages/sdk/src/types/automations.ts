import type { AutomationSchedule, CodexCapability, CodexSandbox, ReasoningEffort } from "@forge/core";
import type { NodeRunTraceItem } from "./workflows.js";

export type { AutomationSchedule };

export type AutomationConfig = {
  executorType?: "local-cli" | "model-api";
  localCliPreset?: string | null;
  effort?: ReasoningEffort;
  model?: string;
  authorizedWorkspace?: string;
  codexSandbox?: CodexSandbox;
  requiredCapabilities?: CodexCapability[];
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
    executor?: string;
    trace?: NodeRunTraceItem[];
    liveOutput?: string;
    errorDetail?: string;
    sessionId?: string | null;
    taskId?: string;
  };
};
