import {
  automationScheduleIntervalMinutes,
  automationScheduleSchema,
  automationSchedulesEqual,
  codexAutomationSandboxes,
  defaultCodexAutomationSandbox,
  localCliPresetIds,
  normalizeAutomationSchedule,
  reasoningEfforts
} from "@forge/core";
import { taskCollaborationModes, type AutomationRunStep } from "@forge/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { Services } from "../server/services.js";
import type { ExecutorResolver } from "../orchestration/executors.js";
import {
  allTeamLocalClisValid,
  effectiveCodexSandboxForTeam,
  hasWritableLocalCli,
  resolveAutomationTeam,
  teamUsesLocalCli
} from "../orchestration/automation-team.js";
import { resolveExecutorUsageModel } from "../execution/providers.js";
import { nextAt, type createAutomations } from "../orchestration/automations.js";
import { taskCollaboratorSchema } from "./task-inputs.js";

const id = z.string().trim().min(1);
const command = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("save"), id: id.optional(), authorize: id.optional(), runNow: z.boolean().optional(),
    config: z.object({
      executorType: z.enum(["local-cli", "model-api"]).optional(),
      localCliPreset: z.enum(localCliPresetIds).nullable().optional(),
      codexSandbox: z.enum(codexAutomationSandboxes).optional(),
      effort: z.enum(reasoningEfforts).optional(),
      model: z.string().trim().min(1).max(256).optional(),
      collaborationMode: z.enum(taskCollaborationModes).optional(),
      collaborators: z.array(taskCollaboratorSchema).max(12).optional(),
      workspaceMode: z.enum(["direct", "worktree"]).optional(),
      tokenBudget: z.number().int().min(1000).max(100_000_000).optional(),
      name: id.max(120), goal: id.max(12000),
      intervalMinutes: z.number().int().min(1).max(525600).optional(),
      schedule: automationScheduleSchema.optional(),
      modelConfigId: id.nullable(), mode: z.enum(["report", "review", "execute"]),
      notify: z.enum(["always", "changes", "never"]),
      timeoutMinutes: z.number().int().min(1).max(1440).optional()
    }).refine(value => value.schedule !== undefined || value.intervalMinutes !== undefined, {
      message: "Schedule or intervalMinutes is required"
    })
  }),
  z.object({ op: z.literal("enable"), id, enabled: z.boolean() }),
  z.object({ op: z.literal("delete"), id }),
  z.object({ op: z.literal("run"), id }),
  z.object({ op: z.literal("cancel"), id }),
  z.object({ op: z.literal("read"), id, runId: id.optional() }),
  z.object({ op: z.literal("continue"), id, runId: id, key: id.optional() }),
  z.object({
    op: z.literal("decide"), id, runId: id, key: id,
    decision: z.enum(["task", "requirement", "dismiss"]), workflowFileId: id.optional()
  }),
  z.object({
    op: z.literal("finding_state"),
    id,
    key: id,
    status: z.enum(["open", "acknowledged", "snoozed", "ignored", "resolved"]),
    snoozedHours: z.number().positive().max(24 * 30).optional()
  })
]);

function formatRunReportMarkdown(
  automationName: string,
  goal: string,
  startedAt: string,
  summary: string,
  findings: Array<{ title: string; action: string }>,
  errorDetail?: string,
  steps?: AutomationRunStep[]
) {
  const parts = [
    `## ${automationName}`,
    summary.trim()
  ];
  if (errorDetail?.trim()) {
    parts.push(`\`\`\`text\n${errorDetail.trim().slice(0, 2000)}\n\`\`\``);
  }
  if (findings.length > 0) {
    parts.push(
      findings
        .map((finding) => `### ${finding.title}\n\n${finding.action}`)
        .join("\n\n")
    );
  }
  if (steps && steps.length > 1) {
    parts.push(
      "### Multi-agent steps\n\n" +
      steps
        .map((step, index) => {
          const head = `${index + 1}. **${step.label}**${step.duty ? ` (${step.duty})` : ""} · ${step.status}`;
          const excerpt = step.output?.trim() ? `\n\n${step.output.trim().slice(0, 1200)}` : "";
          return head + excerpt;
        })
        .join("\n\n")
    );
  }
  parts.push(`---\n_Scheduled run at ${startedAt} · Goal: ${goal.slice(0, 300)}_`);
  return parts.filter(Boolean).join("\n\n");
}

export function registerAutomationRoutes(api: Hono, services: Services & ExecutorResolver,
  scheduler: ReturnType<typeof createAutomations>) {
  const { automations, projects, executionSettings, workflowFiles, workflowRuns, tasks, requirements } = services;
  const path = "/projects/:projectId/automations";
  const busy = new Set<string>();
  api.get(path, async c => {
    const projectId = c.req.param("projectId");
    const items = automations.list(projectId);
    const includeHistory = c.req.query("history") === "1";
    const includeTrace = c.req.query("full") === "1";
    const rawLimit = Number(c.req.query("limit"));
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : (includeHistory && !includeTrace ? 30 : undefined);
    const [settings, projectList] = items.some(item => item.config.mode === "execute")
      ? await Promise.all([executionSettings.getExecutionSettings(), projects.listProjects()])
      : [];
    const project = projectList?.find(p => p.id === projectId);
    const results = await Promise.all(items.map(async item => {
      const { config } = item;
      // Keep the list readable if a saved model has since been removed.
      const team = config.mode === "execute" && settings && project
        ? await resolveAutomationTeam(services, settings, config, project).catch(() => undefined)
        : undefined;
      return {
        ...item, unread: automations.unread(item.id),
        effectiveCodexSandbox: team ? effectiveCodexSandboxForTeam(config, team) : undefined,
        running: automations.isRunning(item.id),
        findingStates: automations.listFindingStates(item.id),
        runs: includeHistory ? automations.history(item.id, { includeTrace, limit }) : []
      };
    }));
    return c.json(results);
  });
  api.get(`${path}/:automationId/runs/:runId`, c => {
    const projectId = c.req.param("projectId");
    const automationId = c.req.param("automationId");
    const runId = c.req.param("runId");
    const item = automations.list(projectId).find(a => a.id === automationId);
    if (!item) return c.json({ error: "Unknown automation" }, 404);
    const run = automations.getRun(runId);
    if (!run || run.automationId !== item.id) return c.json({ error: "Unknown run" }, 404);
    return c.json(run);
  });
  api.post(path, async c => {
    const projectId = c.req.param("projectId");
    const parsed = command.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid automation request" }, 400);
    const input = parsed.data;
    const project = (await projects.listProjects()).find(p => p.id === projectId);
    if (!project) return c.json({ error: "Unknown project" }, 404);
    const item = automations.list(projectId).find(a => a.id === input.id);
    if (input.id && !item) return c.json({ error: "Unknown automation" }, 404);
    if (item && busy.has(item.id)) return c.json({ error: "Operation in progress" }, 409);
    if (item) busy.add(item.id);
    let automationId = item?.id;
    try {
      const history = item ? automations.history(item.id) : [];
      if (history.some(r => r.status === "running") && !["read", "enable", "decide", "continue", "cancel"].includes(input.op)) {
        return c.json({ error: "Automation running" }, 409);
      }
      if (input.op === "save") {
        const { config } = input;
        const settings = await executionSettings.getExecutionSettings();
        if (!config.collaborators?.length) {
          const model = settings.modelConfigs.find(m => m.id === config.modelConfigId);
          if (config.modelConfigId && !model) return c.json({ error: "Unknown model" }, 400);
        }
        const team = await resolveAutomationTeam(services, settings, config, project);
        const codexExecution =
          config.mode === "execute" &&
          Boolean(
            effectiveCodexSandboxForTeam(
              { mode: config.mode, codexSandbox: defaultCodexAutomationSandbox },
              team
            )
          );
        if (!codexExecution && config.codexSandbox) {
          return c.json({ error: "Codex permissions require Codex CLI in execute mode." }, 400);
        }
        const sandbox = codexExecution
          ? config.codexSandbox ?? item?.config.codexSandbox ?? defaultCodexAutomationSandbox
          : undefined;
        const alreadyAuthorized =
          Boolean(project.workspacePath) &&
          item?.config.mode === "execute" &&
          item.config.authorizedWorkspace === project.workspacePath &&
          item.config.codexSandbox === sandbox;
        const hasValidAuthorization =
          alreadyAuthorized || (Boolean(project.workspacePath) && input.authorize === project.workspacePath);
        if (
          config.mode === "execute" &&
          (!hasValidAuthorization || !project.workspacePath || !hasWritableLocalCli(config, team))
        ) {
          return c.json({ error: "Select a local CLI, workspace and authorize execution" }, 400);
        }
        if (teamUsesLocalCli(team) && (!project.workspacePath || !allTeamLocalClisValid(team))) {
          return c.json({ error: "Choose an available Local CLI and a project workspace" }, 400);
        }
        const normalizedSchedule = normalizeAutomationSchedule({
          schedule: config.schedule,
          intervalMinutes: config.intervalMinutes ?? 360
        });
        const hasExplicitTeam = Boolean(config.collaborators && config.collaborators.length > 0);
        const primary = team.members[0];
        const savedConfig = {
          ...config,
          ...(hasExplicitTeam && primary
            ? {
                collaborationMode: team.collaborationMode,
                collaborators: team.members.map((m) => m.collaborator),
                executorType: primary.executor.executorType,
                localCliPreset: primary.executor.localCliPreset ?? null,
                modelConfigId: primary.executor.modelConfigId ?? null
              }
            : {
                collaborationMode: undefined,
                collaborators: undefined
              }),
          ...(codexExecution ? { codexSandbox: sandbox } : {}),
          schedule: normalizedSchedule,
          intervalMinutes: automationScheduleIntervalMinutes(normalizedSchedule),
          ...(config.mode === "execute" ? { authorizedWorkspace: project.workspacePath! } : {})
        };
        const scheduleUnchanged = item &&
          automationSchedulesEqual(normalizeAutomationSchedule(item.config), normalizedSchedule);
        const savedItem = automations.save({
          id: item?.id, projectId,
          config: savedConfig,
          enabled: item?.enabled ?? true,
          nextAt: scheduleUnchanged ? item.nextAt : nextAt(savedConfig)
        });
        automationId = savedItem.id;
        if (input.runNow) {
          scheduler.start(savedItem);
        }
      } else if (item) {
        switch (input.op) {
          case "delete": automations.remove(item.id); break;
          case "enable": {
            const existingNextMs = Date.parse(item.nextAt);
            const preservedNextAt =
              input.enabled && !Number.isNaN(existingNextMs) && existingNextMs > Date.now()
                ? item.nextAt
                : nextAt(item.config);
            automations.save({ ...item, enabled: input.enabled, nextAt: preservedNextAt });
            break;
          }
          case "run":
            if (!scheduler.start(item)) return c.json({ error: "Already running" }, 409);
            return c.json({ id: item.id }, 202);
          case "cancel":
            if (!scheduler.cancel(item)) return c.json({ error: "Not running" }, 409);
            return c.json({ id: item.id });
          case "read":
            for (const run of history) {
              if (run.unread && (!input.runId || run.id === input.runId)) {
                automations.update({ ...run, unread: false });
              }
            }
            break;
          case "continue": {
            const run = history.find(r => r.id === input.runId);
            if (!run || run.status === "running") {
              return c.json({ error: "Wait for the run to finish before continuing" }, 409);
            }
            const finding = input.key ? run.result.findings.find(f => f.key === input.key) : undefined;
            if (input.key && !finding) {
              return c.json({ error: "Unknown finding" }, 404);
            }
            const existingTaskId = finding ? finding.targetId : run.result.taskId;
            if (existingTaskId) {
              const existingTask = await tasks.getTask(existingTaskId);
              if (existingTask && !existingTask.deletedAt) {
                return c.json({ id: item.id, taskId: existingTask.id, task: existingTask });
              }
            }
            const settings = await executionSettings.getExecutionSettings();
            const team = await resolveAutomationTeam(services, settings, item.config, project);
            const primary = team.members[0]!;
            const runStamp = new Date(run.startedAt).toISOString().slice(5, 16).replace("T", " ");
            const title = finding
              ? finding.title
              : `${item.config.name} · ${runStamp}`;
            const body = finding
              ? `${finding.title}\n\n${finding.action}\n\n---\nSource automation: ${item.config.name}\nGoal: ${item.config.goal}`
              : item.config.goal;
            const created = await tasks.createDirectTask({
              projectId,
              title: title.slice(0, 120),
              body,
              ...primary.executor,
              executorLabel: team.executorLabel,
              collaborationMode: team.collaborationMode,
              collaborators: team.members.map((m) => m.collaborator),
              execution: {
                strategy: "quick",
                isolated: false,
                pending: [],
                ...(project.workspacePath ? { directory: project.workspacePath } : {})
              }
            });
            const succeeded = run.status === "succeeded";
            const partial = run.status === "partial";
            const cancelled = run.status === "cancelled";
            const taskStatus = cancelled
              ? "cancelled"
              : succeeded
                ? "completed"
                : partial
                  ? "pending_acceptance"
                  : "failed";
            const workflowStatus = cancelled
              ? "cancelled"
              : succeeded || partial
                ? "succeeded"
                : "failed";
            const nodeStatus = succeeded || partial
              ? "succeeded"
              : run.status === "blocked"
                ? "blocked"
                : cancelled
                  ? "skipped"
                  : "failed";
            const errorMessage =
              run.status === "failed" || run.status === "blocked"
                ? run.result.summary
                : null;
            const reportMarkdown = formatRunReportMarkdown(
              item.config.name,
              item.config.goal,
              run.startedAt,
              succeeded ? run.result.summary : `Automation status: ${run.status}\n\n${run.result.summary}`,
              finding ? [finding] : run.result.findings,
              run.result.errorDetail,
              finding ? undefined : run.result.steps
            );
            const { workflowRun, nodeRuns } = await workflowRuns.createWorkflowRunWithNodes({
              taskId: created.id,
              workflowFileId: "direct-task",
              executorAssignments: { execute: primary.executor },
              nodes: [{ nodeId: "execute", dependsOn: [], sortOrder: 0, status: "running" }]
            });
            const executorModel = resolveExecutorUsageModel(primary.executor);
            const trace = (run.result.trace ?? []).map(entry => entry.usage
              ? {
                  ...entry,
                  id: /^attempt:\d+:/.test(entry.id) ? entry.id : "attempt:1:" + entry.id,
                  usage: entry.usage.model?.trim()
                    ? entry.usage
                    : { ...entry.usage, ...(executorModel ? { model: executorModel } : {}) }
                }
              : entry);
            // Codex resume can inherit the original sandbox when the new task uses CLI defaults.
            const elevated = run.result.codexSandbox && run.result.codexSandbox !== "workspace-write";
            await workflowRuns.updateNodeRunStatus({
              id: nodeRuns[0]!.id,
              status: nodeStatus,
              attemptCount: 1,
              output: reportMarkdown,
              trace,
              sessionId: elevated ? null : run.result.sessionId ?? null,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt ?? new Date().toISOString(),
              errorMessage
            });
            await workflowRuns.updateWorkflowRunStatus({
              id: workflowRun.id,
              status: workflowStatus
            });
            const finalizedTask = await tasks.updateTaskStatus({
              id: created.id,
              status: taskStatus
            });
            if (finding) {
              finding.targetId = finalizedTask.id;
              automations.setFindingStatus({
                automationId: item.id,
                key: finding.key,
                status: "acknowledged",
                linkedTaskId: finalizedTask.id,
                title: finding.title,
                action: finding.action
              });
            } else {
              run.result.taskId = finalizedTask.id;
              run.unread = false;
            }
            automations.update(run);
            scheduler.changed(projectId, item.id, run.id);
            return c.json({ id: item.id, taskId: finalizedTask.id, task: finalizedTask });
          }
          case "finding_state": {
            const snoozedUntil =
              input.status === "snoozed"
                ? new Date(Date.now() + (input.snoozedHours ?? 24) * 3600_000).toISOString()
                : null;
            const findingState = automations.setFindingStatus({
              automationId: item.id,
              key: input.key,
              status: input.status,
              snoozedUntil
            });
            scheduler.changed(projectId, item.id);
            return c.json({ id: item.id, findingState });
          }
          case "decide": {
            const run = history.find(r => r.id === input.runId);
            const finding = run?.result.findings.find(f => f.key === input.key);
            if (!run || !finding || run.result.mode !== "review" || finding.decision) {
              return c.json({ error: "No pending proposal" }, 409);
            }
            const content = { projectId, title: finding.title, body: finding.action };
            if (input.decision === "requirement") {
              const template = input.workflowFileId && await workflowFiles.getWorkflowFileMetadata(input.workflowFileId);
              if (!template || template.templateType === "snapshot" || (template.projectId && template.projectId !== projectId)) {
                return c.json({ error: "Choose a workflow template" }, 400);
              }
              const requirement = await requirements.createRequirement({
                ...content, workflowFileId: template.id, triggerSource: "automation", externalRef: run.id
              });
              finding.targetId = requirement.id;
              services.realtimeEvents.publish({ type: "requirement.updated", requirement });
            } else if (input.decision === "task") {
              const settings = await executionSettings.getExecutionSettings();
              const team = await resolveAutomationTeam(services, settings, item.config, project);
              const primary = team.members[0]!;
              const task = await tasks.createDirectTask({
                ...content,
                ...primary.executor,
                executorLabel: team.executorLabel,
                collaborationMode: team.collaborationMode,
                collaborators: team.members.map((m) => m.collaborator)
              });
              finding.targetId = task.id;
            }
            finding.decision = input.decision;
            automations.setFindingStatus({
              automationId: item.id,
              key: finding.key,
              status: input.decision === "dismiss" ? "ignored" : "acknowledged",
              linkedTaskId: input.decision === "task" ? finding.targetId ?? null : undefined,
              title: finding.title,
              action: finding.action
            });
            run.unread = run.unread && run.result.findings.some(f => !f.decision);
            automations.update(run);
            break;
          }
        }
      }
      scheduler.changed(projectId, automationId);
      return c.json({ id: automationId });
    } catch {
      return c.json({ error: "Unable to save. Check the model, title and template." }, 400);
    } finally {
      if (item) busy.delete(item.id);
    }
  });
}
