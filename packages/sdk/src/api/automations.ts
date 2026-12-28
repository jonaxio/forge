import type { CodexAutomationSandbox } from "@forge/core";
import type { Automation, AutomationConfig, AutomationRun, Task } from "../types/index.js";
import { apiUrl } from "./http.js";

export type AutomationEntry = Automation & {
  runs: AutomationRun[];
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
      decision: "task" | "requirement" | "dismiss"; workflowFileId?: string };

export type AutomationChangeResult = {
  id: string;
  taskId?: string;
  task?: Task;
};

function path(projectId: string) {
  return "/projects/" + encodeURIComponent(projectId) + "/automations";
}

export async function listAutomations(projectId: string, history = false, baseUrl = ""): Promise<AutomationEntry[]> {
  const response = await fetch(apiUrl(baseUrl, path(projectId) + (history ? "?history=1" : "")));
  if (!response.ok) throw new Error("Unable to load automations");
  return response.json();
}

export async function changeAutomation(projectId: string, command: AutomationCommand, baseUrl = ""): Promise<AutomationChangeResult> {
  const response = await fetch(apiUrl(baseUrl, path(projectId)), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command)
  });
  if (!response.ok) throw new Error((await response.json()).error ?? "Automation failed");
  return response.json();
}
