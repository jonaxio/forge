import { getLocalCliPreset, isLocalCliPresetId } from "@forge/core";
import type {
  ExecutionSettings,
  Project,
  Task,
  TaskCollaborationMode,
  TaskCollaborator,
  TaskStrategy,
  WorkflowRunWithNodes
} from "@forge/db";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { LocalCliQuotaMap } from "../execution/local-cli-quota.js";
import type { DetectedLocalCli } from "../execution/local-cli-runner.js";
import type { ParallelScopePlan } from "../execution/scope-planning.js";

export type ForgeApiClientOptions = {
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  home?: string;
  sleep?: (ms: number) => Promise<void>;
  token?: string | null;
};

export type ConfiguredAgentSummary = {
  defaultModel?: string | null;
  effort?: "low" | "medium" | "high" | null;
  id: string;
  kind: "local-cli" | "model-api";
  label: string;
  localCliPreset?: string | null;
  modelProvider?: string | null;
  readOnlySupported: boolean;
  ready: boolean;
};

export type TaskStatusSummary = {
  checks: NonNullable<NonNullable<Task["execution"]>["checks"]>;
  collaborationMode?: TaskCollaborationMode;
  collaborators: Array<{
    duty?: TaskCollaborator["duty"];
    executorType: TaskCollaborator["executorType"];
    label: string;
    localCliPreset?: string | null;
    role?: string | null;
    scope?: string[];
  }>;
  id: string;
  isolated: boolean;
  latestRun: {
    id: string;
    nodes: Array<{
      attemptCount: number;
      errorMessage: string | null;
      nodeId: string;
      outputExcerpt: string;
      status: string;
    }>;
    status: string;
  } | null;
  projectId: string | null;
  reviewUrl: string;
  status: Task["status"];
  title: string;
  updatedAt: string;
};

export type DelegateTaskInput = {
  agents?: string[];
  cwd?: string;
  goal: string;
  isolated?: boolean;
  mode?: TaskCollaborationMode;
  pollIntervalMs?: number;
  project?: string;
  strategy?: TaskStrategy;
  timeoutMs?: number;
  title?: string;
  verifyCommands?: string[];
  wait?: boolean;
};

export function resolveForgeBaseUrl(
  options: { baseUrl?: string; host?: string; port?: number | string } = {},
  env: NodeJS.ProcessEnv = process.env
): string {
  const explicit = options.baseUrl?.trim() || env.FORGE_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  const host = (options.host?.trim() || env.FORGE_HOST?.trim() || "127.0.0.1");
  const port = String(options.port ?? env.PORT ?? "8666").trim();
  const displayHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${displayHost}:${port}`;
}

export function loadForgeAuthToken(
  env: NodeJS.ProcessEnv = process.env,
  home = env.HOME?.trim() || homedir()
): string | null {
  const fromEnv = env.FORGE_AUTH_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const tokenPath = join(home, ".forge", "auth-token");
  if (!existsSync(tokenPath)) return null;
  try {
    const token = readFileSync(tokenPath, "utf8").trim();
    return token || null;
  } catch {
    return null;
  }
}

function deriveTaskTitle(goal: string, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim().slice(0, 120);
  const firstLine = goal.trim().split(/\r?\n/)[0]?.trim() || "Forge task";
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

function buildReviewUrl(baseUrl: string, project: Project | null, taskId: string): string {
  const params = new URLSearchParams();
  if (project) params.set("project", project.shortId || project.id);
  params.set("task", taskId);
  return `${baseUrl}/tasks?${params.toString()}`;
}

function matchesWorkspace(cwd: string, workspacePath: string): boolean {
  const resolvedCwd = resolve(cwd);
  const resolvedWorkspace = resolve(workspacePath);
  return (
    resolvedCwd === resolvedWorkspace ||
    resolvedCwd.startsWith(resolvedWorkspace + sep)
  );
}

export function createForgeApiClient(options: ForgeApiClientOptions = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME?.trim() ?? homedir();
  const baseUrl = resolveForgeBaseUrl({ baseUrl: options.baseUrl }, env);
  const token = options.token !== undefined ? options.token : loadForgeAuthToken(env, home);
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (token && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${token}`);
    }
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/api${path}`, { ...init, headers });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Forge server is not reachable at ${baseUrl} (${detail}). Start it with "forge --daemon" or pass --url.`
      );
    }

    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    if (!response.ok) {
      throw new Error(body?.error ?? `Forge API ${path} failed with HTTP ${response.status}`);
    }
    return body as T;
  }

  async function listProjects(): Promise<Project[]> {
    const data = await request<{ projects: Project[] }>("/projects");
    return data.projects;
  }

  async function resolveProject(input: { cwd?: string; project?: string }): Promise<Project | null> {
    const all = await listProjects();
    if (input.project?.trim()) {
      const query = input.project.trim().toLowerCase();
      const matched = all.find(
        (item) =>
          item.id.toLowerCase() === query ||
          item.shortId?.toLowerCase() === query ||
          item.name.toLowerCase() === query
      );
      if (!matched) {
        throw new Error(
          `Project "${input.project}" not found. Available projects: ${all.map((p) => `${p.name} (${p.shortId})`).join(", ") || "none"}`
        );
      }
      return matched;
    }

    if (input.cwd?.trim()) {
      const matches = all
        .filter((item) => item.workspacePath && matchesWorkspace(input.cwd!, item.workspacePath))
        .sort((a, b) => resolve(b.workspacePath!).length - resolve(a.workspacePath!).length);
      if (matches[0]) return matches[0];
    }

    return all.length === 1 ? all[0]! : null;
  }

  async function listAgents(options: { includeQuotas?: boolean } = {}): Promise<{
    agents: ConfiguredAgentSummary[];
    installedClis: DetectedLocalCli[];
    quotas: LocalCliQuotaMap;
    settings: ExecutionSettings;
  }> {
    const [settingsRes, cliRes, quotaRes] = await Promise.all([
      request<{ executionSettings: ExecutionSettings }>("/execution-settings"),
      request<{ localClis: DetectedLocalCli[] }>("/local-clis?includeVersion=false").catch(() => ({
        localClis: [] as DetectedLocalCli[]
      })),
      options.includeQuotas
        ? request<{ quotas: LocalCliQuotaMap }>("/local-clis/quota").catch(() => ({
            quotas: {} as LocalCliQuotaMap
          }))
        : Promise.resolve({ quotas: {} as LocalCliQuotaMap })
    ]);
    const settings = settingsRes.executionSettings;
    const localClis = cliRes.localClis ?? [];
    const installedById = new Map(localClis.map((cli) => [cli.id, cli]));
    const agents: ConfiguredAgentSummary[] = (settings.modelConfigs ?? []).map((config) => {
      if (config.kind === "local-cli") {
        const presetId = config.localCliPreset?.trim() || "custom";
        const preset = getLocalCliPreset(presetId);
        const installed = installedById.get(presetId as DetectedLocalCli["id"]);
        return {
          defaultModel: config.localCliModel || null,
          effort: config.effort ?? null,
          id: config.id,
          kind: "local-cli",
          label: config.name,
          localCliPreset: presetId,
          readOnlySupported: Boolean(preset?.readOnlyArgs),
          ready: presetId === "custom" ? Boolean(config.localCliCommandOverride?.trim()) : Boolean(installed?.installed ?? true)
        };
      }
      return {
        defaultModel: config.modelName || null,
        effort: config.effort ?? null,
        id: config.id,
        kind: "model-api",
        label: config.name,
        modelProvider: config.modelProvider,
        readOnlySupported: true,
        ready: Boolean(config.modelName?.trim())
      };
    });

    return {
      agents,
      installedClis: localClis.filter((cli) => cli.installed),
      quotas: quotaRes.quotas,
      settings
    };
  }

  async function resolveCollaborators(specs: string[] | undefined): Promise<Array<Omit<TaskCollaborator, "id" | "label"> & { id?: string; label?: string }> | undefined> {
    const cleaned = (specs ?? []).map((item) => item.trim()).filter(Boolean);
    if (!cleaned.length) return undefined;

    const { agents } = await listAgents();
    return cleaned.map((raw) => {
      const lower = raw.toLowerCase();
      const byConfig =
        agents.find((agent) => agent.id.toLowerCase() === lower) ??
        agents.find((agent) => agent.label.toLowerCase() === lower) ??
        agents.find((agent) => agent.kind === "local-cli" && agent.localCliPreset?.toLowerCase() === lower);
      if (byConfig) {
        return {
          executorType: byConfig.kind,
          label: byConfig.label,
          ...(byConfig.kind === "local-cli" ? { localCliPreset: byConfig.localCliPreset ?? null } : {}),
          modelConfigId: byConfig.id
        };
      }
      if (isLocalCliPresetId(lower)) {
        const preset = getLocalCliPreset(lower);
        return {
          executorType: "local-cli" as const,
          label: preset?.name ?? lower,
          localCliPreset: lower
        };
      }
      throw new Error(
        `Unknown agent "${raw}". Use a configured model ID/name or a Local CLI preset (e.g. codex, agy, claude).`
      );
    });
  }

  async function summarizeTaskStatus(taskId: string, project?: Project | null): Promise<TaskStatusSummary> {
    const [{ task }, { workflowRuns }] = await Promise.all([
      request<{ task: Task }>(`/tasks/${encodeURIComponent(taskId)}`),
      request<{ workflowRuns: WorkflowRunWithNodes[] }>(`/tasks/${encodeURIComponent(taskId)}/workflow-runs`)
    ]);
    const resolvedProject =
      project !== undefined
        ? project
        : task.projectId
          ? (await listProjects()).find((item) => item.id === task.projectId) ?? null
          : null;
    const latest = workflowRuns.at(-1) ?? null;
    return {
      checks: task.execution?.checks ?? [],
      collaborationMode: task.collaborationMode,
      collaborators: (task.collaborators ?? []).map((member) => ({
        ...(member.duty ? { duty: member.duty } : {}),
        executorType: member.executorType,
        label: member.label,
        ...(member.localCliPreset ? { localCliPreset: member.localCliPreset } : {}),
        ...(member.role ? { role: member.role } : {}),
        ...(member.scope?.length ? { scope: member.scope } : {})
      })),
      id: task.id,
      isolated: Boolean(task.execution?.isolated),
      latestRun: latest
        ? {
            id: latest.workflowRun.id,
            nodes: latest.nodeRuns.map((node) => ({
              attemptCount: node.attemptCount,
              errorMessage: node.errorMessage ?? null,
              nodeId: node.nodeId,
              outputExcerpt: (node.output ?? "").trim().slice(0, 2000),
              status: node.status
            })),
            status: latest.workflowRun.status
          }
        : null,
      projectId: task.projectId,
      reviewUrl: buildReviewUrl(baseUrl, resolvedProject, task.id),
      status: task.status,
      title: task.title,
      updatedAt: task.updatedAt
    };
  }

  async function waitForTask(
    taskId: string,
    options: { pollIntervalMs?: number; project?: Project | null; timeoutMs?: number } = {}
  ): Promise<TaskStatusSummary> {
    const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 1000);
    const timeoutMs = Math.max(1000, options.timeoutMs ?? 600_000);
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const summary = await summarizeTaskStatus(taskId, options.project);
      if (summary.status !== "running" && summary.status !== "init") {
        return summary;
      }
      if (Date.now() >= deadline) {
        return summary;
      }
      await sleep(pollIntervalMs);
    }
  }

  async function planScopes(input: {
    agents: string[];
    cwd?: string;
    goal: string;
    project?: string;
  }): Promise<ParallelScopePlan> {
    const project = await resolveProject({ cwd: input.cwd, project: input.project });
    const members = await resolveCollaborators(input.agents);
    if (!members || members.length < 2) {
      throw new Error("Parallel scope planning requires at least two agents.");
    }
    return request<ParallelScopePlan>("/tasks/plan-scopes", {
      method: "POST",
      body: JSON.stringify({
        goal: input.goal,
        members,
        projectId: project?.id ?? null
      })
    });
  }

  async function delegateTask(input: DelegateTaskInput) {
    const project = await resolveProject({ cwd: input.cwd, project: input.project });
    if (!project) {
      throw new Error(
        "Could not infer a Forge Project from the current directory. Pass project (name, shortId, or id) explicitly."
      );
    }
    const collaborators = await resolveCollaborators(input.agents);
    const collaborationMode: TaskCollaborationMode | undefined =
      input.mode ??
      (collaborators && collaborators.length > 1 ? "smart" : undefined);
    const strategy: TaskStrategy | undefined =
      input.strategy ?? (collaborationMode === "development" ? "quick" : undefined);
    const isolated =
      input.isolated !== undefined
        ? input.isolated
        : collaborationMode === "development" || !["analysis", "plan"].includes(strategy ?? "quick");

    const { task } = await request<{ task: Task }>("/tasks", {
      method: "POST",
      body: JSON.stringify({
        body: input.goal,
        ...(collaborationMode ? { collaborationMode } : {}),
        ...(collaborators ? { collaborators } : {}),
        isolated,
        projectId: project.id,
        ...(strategy ? { strategy } : {}),
        title: deriveTaskTitle(input.goal, input.title),
        ...(input.verifyCommands?.length ? { verifyCommands: input.verifyCommands } : {})
      })
    });

    const started = await request<{
      nodeRuns: WorkflowRunWithNodes["nodeRuns"];
      task: Task;
      workflowRun: WorkflowRunWithNodes["workflowRun"];
    }>(`/tasks/${encodeURIComponent(task.id)}/run`, {
      method: "POST",
      body: JSON.stringify({})
    });

    const reviewUrl = buildReviewUrl(baseUrl, project, task.id);
    if (input.wait) {
      const summary = await waitForTask(task.id, {
        pollIntervalMs: input.pollIntervalMs,
        project,
        timeoutMs: input.timeoutMs
      });
      return {
        ...summary,
        waited: true
      };
    }

    return {
      collaborationMode: started.task.collaborationMode,
      collaborators: (started.task.collaborators ?? []).map((member) => ({
        label: member.label,
        ...(member.role ? { role: member.role } : {}),
        ...(member.scope?.length ? { scope: member.scope } : {})
      })),
      id: started.task.id,
      isolated: Boolean(started.task.execution?.isolated),
      projectId: started.task.projectId,
      reviewUrl,
      status: started.task.status,
      title: started.task.title,
      waited: false,
      workflowRunId: started.workflowRun.id
    };
  }

  async function getTaskDiff(taskId: string) {
    const { task } = await request<{ task: Task }>(`/tasks/${encodeURIComponent(taskId)}`);
    const project = task.projectId
      ? (await listProjects()).find((item) => item.id === task.projectId) ?? null
      : null;
    const reviewUrl = buildReviewUrl(baseUrl, project, task.id);
    const { workflowRuns } = await request<{ workflowRuns: WorkflowRunWithNodes[] }>(
      `/tasks/${encodeURIComponent(taskId)}/workflow-runs`
    );
    const latestRun = workflowRuns.at(-1);
    const latestOutput =
      [...(latestRun?.nodeRuns ?? [])]
        .reverse()
        .find((node) => Boolean(node.output?.trim()))
        ?.output?.trim() ?? "";

    if (task.execution?.workspace) {
      const workspaceDiff = await request<{
        diff?: string;
        summary?: string;
        truncated?: boolean;
      }>(`/tasks/${encodeURIComponent(taskId)}/workspace`, {
        method: "POST",
        body: JSON.stringify({ action: "diff" })
      });
      return {
        diff: workspaceDiff.diff ?? "",
        isolated: true,
        latestOutput: latestOutput.slice(0, 4000),
        reviewUrl,
        status: task.status,
        summary: workspaceDiff.summary ?? "",
        taskId: task.id,
        truncated: Boolean(workspaceDiff.truncated)
      };
    }

    return {
      diff: "",
      isolated: false,
      latestOutput: latestOutput.slice(0, 8000),
      reviewUrl,
      status: task.status,
      summary: "Task does not have an isolated Git worktree diff.",
      taskId: task.id,
      truncated: false
    };
  }

  async function followupTask(
    taskId: string,
    feedback: string,
    options: { pollIntervalMs?: number; timeoutMs?: number; wait?: boolean } = {}
  ) {
    const result = await request<{ queued?: boolean; task: Task; workflowRun?: { id: string } }>(
      `/tasks/${encodeURIComponent(taskId)}/run`,
      {
        method: "POST",
        body: JSON.stringify({ feedback })
      }
    );
    if (options.wait && !result.queued) {
      return waitForTask(taskId, options);
    }
    return {
      queued: Boolean(result.queued),
      status: result.task.status,
      taskId: result.task.id,
      ...(result.workflowRun ? { workflowRunId: result.workflowRun.id } : {})
    };
  }

  async function cancelTask(taskId: string) {
    const { workflowRuns } = await request<{ workflowRuns: WorkflowRunWithNodes[] }>(
      `/tasks/${encodeURIComponent(taskId)}/workflow-runs`
    );
    const active = [...workflowRuns]
      .reverse()
      .find((entry) => entry.workflowRun.status === "running");
    if (!active) {
      throw new Error("No running Workflow Run found for this task.");
    }
    const cancelled = await request<{ task: Task; workflowRun: { id: string; status: string } }>(
      `/tasks/${encodeURIComponent(taskId)}/workflow-runs/${encodeURIComponent(active.workflowRun.id)}/cancel`,
      { method: "POST" }
    );
    return {
      status: cancelled.task.status,
      taskId: cancelled.task.id,
      workflowRunId: cancelled.workflowRun.id
    };
  }

  return {
    baseUrl,
    cancelTask,
    delegateTask,
    followupTask,
    getTaskDiff,
    getTaskStatus: summarizeTaskStatus,
    listAgents,
    listProjects,
    planScopes,
    resolveProject
  };
}

export type ForgeApiClient = ReturnType<typeof createForgeApiClient>;
