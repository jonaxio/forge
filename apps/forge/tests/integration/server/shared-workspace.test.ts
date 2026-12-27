import {
  createInstanceCoordinator, createSqliteTaskRepository, createSqliteProjectRepository,
  createSqliteWorkflowRunRepository, createSqliteExecutionSettingsRepository
} from "@forge/db";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp } from "../../../src/app.js";
import { recoverInterruptedTasks } from "../../../src/orchestration/recovery.js";

it("runs separate APIs with shared data, scoped recovery and scheduler takeover", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-peers-"));
  const path = join(dir, "test.sqlite");
  const open = (port: number, execute: () => Promise<{ output: string }>) => {
    const tasks = createSqliteTaskRepository(path);
    const runs = createSqliteWorkflowRunRepository(path);
    const coordinator = createInstanceCoordinator(path, port);
    const app = createApp({
      coordinator, taskRepository: tasks, workflowRunRepository: runs,
      projectRepository: createSqliteProjectRepository(path),
      executionSettingsRepository: createSqliteExecutionSettingsRepository(path),
      taskWorkflowNodeExecutor: execute
    });
    return { app, tasks, runs, coordinator };
  };
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const first = open(8666, async () => { await pending; return { output: "first" }; });
  const execute = vi.fn(async () => ({ output: "second" }));
  const second = open(18666, execute);
  const post = (server: typeof first, route: string, body = {}) =>
    server.app.request("/api/" + route, { method: "POST", body: JSON.stringify(body) });
  let closed = false;
  try {
    await first.app.recoverWorkflows();
    const project = await (await post(first, "projects", { name: "TEST-测试项目", workspacePath: dir })).json();
    expect(await (await second.app.request("/api/projects")).json()).toMatchObject({ projects: [project] });
    const { task } = await (await post(second, "tasks", {
      title: "test", body: "test", projectId: project.id, executorType: "local-cli", localCliPreset: "codex"
    })).json();
    const run = "tasks/" + task.id + "/run";
    expect((await post(first, run)).status).toBe(201);
    await second.app.recoverWorkflows();
    expect(second.coordinator.owner("scheduler")?.port).toBe(8666);
    expect(first.coordinator.busy()).toBe(true);
    expect(second.coordinator.busy()).toBe(false);
    await recoverInterruptedTasks(second.tasks, second.runs, second.coordinator);
    expect((await second.tasks.getTask(task.id))?.status).toBe("running");
    const conflict = await post(second, run);
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toContain("8666");
    expect(execute).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(first.coordinator.busy()).toBe(false));
    first.app.closeInstances();
    closed = true;
    await vi.waitFor(() => expect(second.coordinator.owner("scheduler")?.port).toBe(18666), { timeout: 3000 });
    expect((await post(second, run)).status).toBe(201);
    await vi.waitFor(() => expect(second.coordinator.busy()).toBe(false));
    expect(execute).toHaveBeenCalledOnce();
    expect(await second.runs.listWorkflowRuns(task.id)).toHaveLength(2);
  } finally {
    finish();
    if (!closed) first.app.closeInstances();
    second.app.closeInstances();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("transfers scheduler leadership to a newer build and reports outdated legacy peers on /api/instance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-peers-version-"));
  const path = join(dir, "test.sqlite");
  const legacyTasks = createSqliteTaskRepository(path);
  const legacyCoordinator = createInstanceCoordinator(path, 18666, { buildTime: 0, codeRevision: "" });
  const legacyApp = createApp({
    coordinator: legacyCoordinator,
    taskRepository: legacyTasks,
    workflowRunRepository: createSqliteWorkflowRunRepository(path),
    projectRepository: createSqliteProjectRepository(path),
    executionSettingsRepository: createSqliteExecutionSettingsRepository(path)
  });
  await legacyApp.recoverWorkflows();
  expect(legacyCoordinator.owner("scheduler")?.port).toBe(18666);

  const modernCoordinator = createInstanceCoordinator(path, 8666, {
    buildTime: 1_798_370_000_000,
    codeRevision: "4af8ec08be"
  });
  const modernApp = createApp({
    coordinator: modernCoordinator,
    taskRepository: createSqliteTaskRepository(path),
    workflowRunRepository: createSqliteWorkflowRunRepository(path),
    projectRepository: createSqliteProjectRepository(path),
    executionSettingsRepository: createSqliteExecutionSettingsRepository(path)
  });
  try {
    await modernApp.recoverWorkflows();
    expect(modernCoordinator.owner("scheduler")?.port).toBe(8666);

    const status = await (await modernApp.request("/api/instance")).json();
    expect(status).toMatchObject({
      port: 8666,
      busy: false,
      revision: "4af8ec08be",
      schedulerPort: 8666,
      outdatedPeers: [
        {
          port: 18666,
          revision: null,
          legacySchedulerRisk: true
        }
      ]
    });
  } finally {
    modernApp.closeInstances();
    legacyApp.closeInstances();
    rmSync(dir, { recursive: true, force: true });
  }
});
