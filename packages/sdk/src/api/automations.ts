import type { CodexAutomationSandbox } from "@forge/core";
import type {
  Automation,
  AutomationConfig,
  AutomationFindingState,
  AutomationFindingStatus,
  AutomationRun,
  Task
} from "../types/index.js";
import { apiUrl } from "./http.js";

export type AutomationEntry = Automation & {
  runs: AutomationRun[];
  findingStates?: AutomationFindingState[];
  effectiveCodexSandbox?: AutomationConfig["codexSandbox"];
  unread: number;
  running?: boolean;
};
type AutomationInput = Omit<AutomationConfig, "codexSandbox"> & { codexSandbox?: CodexAutomationSandbox };
export type AutomationCommand =
  | { op: "save"; config: AutomationInput; id?: string; authorize?: string; runNow?: boolean }
  | { op: "enable"; id: string; enabled: boolean }
  | { op: "delete" | "run" | "cancel"; id: string }
  | { op: "read"; id: string; runId?: string }
  | { op: "continue"; id: string; runId: string; key?: string }
  | { op: "decide"; id: string; runId: string; key: string;
      decision: "task" | "requirement" | "dismiss"; workflowFileId?: string }
  | { op: "finding_state"; id: string; key: string; status: AutomationFindingStatus; snoozedHours?: number };

export type AutomationChangeResult = {
  id: string;
  taskId?: string;
  task?: Task;
  findingState?: AutomationFindingState;
};

function path(projectId: string) {
  return "/projects/" + encodeURIComponent(projectId) + "/automations";
}

export async function listAutomations(
  projectId: string,
  history = false,
  baseUrl = "",
  options?: { full?: boolean; limit?: number }
): Promise<AutomationEntry[]> {
  const params = new URLSearchParams();
  if (history) params.set("history", "1");
  if (options?.full) params.set("full", "1");
  if (options?.limit) params.set("limit", String(options.limit));
  const query = params.toString();
  const response = await fetch(apiUrl(baseUrl, path(projectId) + (query ? `?${query}` : "")));
  if (!response.ok) throw new Error("Unable to load automations");
  return response.json();
}

export async function getAutomationRun(
  projectId: string,
  automationId: string,
  runId: string,
  baseUrl = ""
): Promise<AutomationRun> {
  const response = await fetch(
    apiUrl(
      baseUrl,
      `${path(projectId)}/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(runId)}`
    )
  );
  if (!response.ok) throw new Error("Unable to load automation run");
  return response.json();
}

export async function changeAutomation(projectId: string, command: AutomationCommand, baseUrl = ""): Promise<AutomationChangeResult> {
  const response = await fetch(apiUrl(baseUrl, path(projectId)), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command)
  });
  if (!response.ok) throw new Error((await response.json()).error ?? "Automation failed");
  return response.json();
}
