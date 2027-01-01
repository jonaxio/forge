import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLocalCliInvocation } from "@forge/core";
import { createSqliteAutomationRepository, createInMemoryWorkflowFileRepository } from "@forge/db";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "../../../src/app.js";
import type { LocalCliPromptExecutor } from "../../../src/execution/providers.js";
import { readSseEvent } from "./sse-fixtures.js";

const config = {
  name: "Check", goal: "Check open issues", intervalMinutes: 360,
  mode: "review", notify: "changes", modelConfigId: null
} as const;

async function setup(enableCronScheduler = false, executor?: LocalCliPromptExecutor, workspacePath = "/tmp") {
  const repo = createSqliteAutomationRepository();
  const workflowFileRepository = createInMemoryWorkflowFileRepository();
  const prompts: string[] = [];
  const app = createApp({
    enableCronScheduler,
    workflowFileRepository,
    automationRepository: repo,
    localCliExecutor: executor ?? (async input => {
      prompts.push(input.prompt);
      expect(input.permissionMode).toBe("default");
      expect(input.extraArgs).toContain("read-only");
      return {
        stdout: prompts.length === 3 ? JSON.stringify({ error: "Access denied" }) : JSON.stringify({
          summary: "Report", findings: [{ key: "issue-1", title: "Fix", action: "Add tests", decision: "task" }]
        }),
        stderr: "", exitCode: 0, durationMs: 0, command: "", args: [], trace: [], sessionId: null
      };
    })
  });
  const post = (path: string, data: unknown) => app.request(path, { method: "POST", body: JSON.stringify(data) });
  const project = await (await post("/api/projects", {
    name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath
  })).json();
  const path = "/api/projects/" + project.id + "/automations";
  const send = (data: unknown) => post(path, data);
  const { id } = await (await send({ op: "save", config })).json();
  return { app, id, repo, prompts, send, path, project, workflowFileRepository };
}

async function setupCodex(report: object, scheduled = false) {
  const workspace = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  onTestFinished(() => rm(workspace, { recursive: true, force: true }));
  const calls: string[][] = [];
  const context = await setup(scheduled, async input => {
    calls.push(buildLocalCliInvocation(input).args);
    return {
      stdout: JSON.stringify(report), stderr: "", exitCode: 0, durationMs: 0,
      command: "", args: [], trace: [], sessionId: "thread"
    };
  }, workspace);
  return { ...context, workspace, calls };
}

describe("project automations", () => {
  it("defaults Codex execution to full access and binds authorization to the selected sandbox", async () => {
    const { id, send, repo, app, project, workspace, calls } = await setupCodex({
      status: "partial", summary: "Checked routes. WebKit unavailable.",
      findings: [{ key: "a", title: "A", action: "Install WebKit" }]
    });
    const execute = { ...config, mode: "execute" };
    const save = (patch: object, authorize?: string) =>
      send({ op: "save", id, config: { ...execute, ...patch }, authorize });
    const full = { codexSandbox: "danger-full-access" };
    for (const patch of [ { codexSandbox: "all" }, { codexSandbox: "workspace-write" },
      { ...full, mode: "review" }, { ...full, mode: "report" }, { ...full, localCliPreset: "claude" } ]) {
      expect((await save(patch, workspace)).status).toBe(400);
    }
    const run = async () => {
      expect((await send({ op: "run", id })).status).toBe(202);
      await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
      return repo.history(id)[0]!;
    };
    expect((await save({})).status).toBe(400);
    expect((await save({}, workspace)).status).toBe(200);
    expect(repo.list(project.id)[0]?.config).toMatchObject(full);
    const partial = await run();
    expect(partial).toMatchObject({ status: "partial", unread: true,
      result: { ...full, sessionId: "thread", findings: [{ key: "a" }] } });
    expect(calls[0]).toContain("danger-full-access");
    expect(calls[0]).not.toContain("workspace-write");
    const continued = await (await send({ op: "continue", id, runId: partial.id })).json();
    expect(continued.task.status).toBe("pending_acceptance");
    const { workflowRuns } = await (await app.request(`/api/tasks/${continued.taskId}/workflow-runs`)).json();
    expect(workflowRuns[0].workflowRun.status).toBe("succeeded");
    expect(workflowRuns[0].nodeRuns[0].status).toBe("succeeded");
    expect(workflowRuns[0].nodeRuns[0].errorMessage).toBeNull();
    expect(workflowRuns[0].nodeRuns[0].output).toContain("partial");
    expect(workflowRuns[0].nodeRuns[0].sessionId).toBe("thread");
    expect(repo.history(id)[0]?.result.sessionId).toBe("thread");
    const network = { codexSandbox: "workspace-write-network" };
    expect((await save(network)).status).toBe(400);
    expect((await save(network, workspace)).status).toBe(200);
    expect((await save({ goal: "Check the browser, then commit the report" })).status).toBe(200);
    expect(repo.list(project.id)[0]?.config).toMatchObject(network);
    expect(await run()).toMatchObject({ status: "partial", unread: true,
      result: { ...network, sessionId: "thread", findings: [] } });
    expect(calls[1]).toContain("sandbox_workspace_write.network_access=true");
    expect(calls[1]).not.toContain("danger-full-access");
    expect((await save(full)).status).toBe(400);
    await app.request("/api/projects/" + project.id, {
      method: "PATCH", body: JSON.stringify({ defaultLocalCliPreset: "claude" })
    });
    expect((await run()).status).toBe("blocked");
    expect(calls).toHaveLength(2);
  });

  it("reuses the initial full access grant on every scheduled Codex run", async () => {
    vi.useFakeTimers();
    try {
      const { app, repo, send, workspace, calls } = await setupCodex({ status: "succeeded", summary: "Done" }, true);
      const { id } = await (await send({
        op: "save", config: { ...config, mode: "execute", intervalMinutes: 5 }, authorize: workspace
      })).json();
      await app.recoverWorkflows();
      for (const count of [1, 2]) {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
        expect(repo.history(id)).toHaveLength(count);
        expect(calls[count - 1]).toContain("danger-full-access");
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([undefined, "workspace-write"] as const)("preserves earlier workspace-only grants (%s)", async codexSandbox => {
    const { id, repo, project, send, calls, app, path } = await setupCodex({ status: "blocked", summary: "No network" });
    const read = async () => (await (await app.request(path + "?history=1")).json())[0];
    expect((await read()).effectiveCodexSandbox).toBeUndefined();
    const item = repo.list(project.id)[0]!;
    const execute = { ...config, mode: "execute" } as const;
    repo.save({ ...item, config: { ...execute, authorizedWorkspace: project.workspacePath, codexSandbox } });
    expect((await read()).effectiveCodexSandbox).toBe("workspace-write");
    expect(repo.list(project.id)[0]?.config.codexSandbox).toBe(codexSandbox);
    const updated = { op: "save", id, config: { ...execute, codexSandbox: "danger-full-access" } };
    expect((await send(updated)).status).toBe(400);
    await send({ op: "run", id });
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    expect(calls[0]).toContain("sandbox_workspace_write.network_access=false");
    expect(repo.history(id)[0]).toMatchObject({ status: "blocked", result: { codexSandbox: "workspace-write" } });
    expect((await send({ ...updated, authorize: project.workspacePath })).status).toBe(200);
    expect(repo.list(project.id)[0]?.config.codexSandbox).toBe("danger-full-access");
    expect(await read()).toMatchObject({
      effectiveCodexSandbox: "danger-full-access", runs: [{ result: { codexSandbox: "workspace-write" } }]
    });
  });

  it.each([
    ["## 部分完成\n浏览器被沙箱阻止", "partial"],
    ['{"summary":"**本次巡检仅部分完成**，无法提交"}', "partial"],
    ['部分完成。\n```json\n{"summary":"报告已生成，推送未执行"}\n```', "partial"],
    ["Status: Partially completed. Could not run tests.", "partial"],
    ['{"status":"blocked","summary":"No access"}', "blocked"],
    ["**环境受阻**：端口无法监听", "blocked"],
    ['{"status":"unknown","summary":"No access"}', "failed"],
    ['{"error":"Assertion failed"}', "failed"],
    ['{"status":"failed","summary":"Tests failed"}', "failed"],
    ["已全部完成，修复了上次的部分完成问题。", "succeeded"]
  ])("persists explicit outcomes from %s", async (stdout, status) => {
    const { id, repo, send } = await setup(false, async () => ({
      stdout, stderr: "", exitCode: 0, durationMs: 0, command: "", args: [], trace: [], sessionId: null
    }));
    await send({ op: "run", id });
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    expect(repo.history(id)[0]).toMatchObject({ status, unread: status !== "succeeded" });
  });

  it("separates permission denials from CLI failures and honors muted notifications", async () => {
    const { id, repo, send } = await setup(false, async () => {
      throw Object.assign(new Error("Codex failed: EROFS"), { sessionId: "thread" });
    });
    await send({ op: "save", id, config: { ...config, notify: "never" }, runNow: true });
    await vi.waitFor(() => expect(repo.history(id)[0]).toMatchObject({
      status: "blocked", unread: false,
      result: { errorDetail: "Codex failed: EROFS", sessionId: "thread" }
    }));
  });

  it("collapses missed intervals into one run and continues on the saved cadence", async () => {
    vi.useFakeTimers();
    try {
      const { app, repo, id, prompts } = await setup(true);
      vi.setSystemTime(Date.now() + 24 * 3600000);
      await Promise.all([app.recoverWorkflows(), app.recoverWorkflows()]);
      await vi.advanceTimersByTimeAsync(30000);
      expect(prompts).toHaveLength(1);
      const [item] = repo.due("9999");
      vi.setSystemTime(new Date(item!.nextAt));
      await vi.advanceTimersByTimeAsync(30000);
      expect(prompts).toHaveLength(2);
      expect(repo.history(id)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires initial workspace authorization, allows project-default CLI execute, keeps authorization across edits, and blocks directory drift", async () => {
    const { app, id, project, repo, prompts, send } = await setup();
    const save = { op: "save", id, config: { ...config, mode: "execute" } };
    expect((await send({ ...save, authorize: "/another" })).status).toBe(400);
    // Project default is already a Local CLI (codex), so no explicit preset override is required.
    expect((await send({ ...save, authorize: project.workspacePath })).status).toBe(200);
    // Subsequent edits to the same authorized workspace keep authorization without re-sending authorize.
    expect((await send({ op: "save", id, config: { ...config, mode: "execute", goal: "Updated patrol goal" } })).status).toBe(200);
    const response = await app.request("/api/projects/" + project.id, {
      method: "PATCH", body: JSON.stringify({ workspacePath: null })
    });
    expect(response.ok).toBe(true);
    await send({ op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("blocked"));
    expect(prompts).toEqual([]);
  });

  it("converts a proposal into a requirement only with a valid template", async () => {
    const { id, repo, send, workflowFileRepository } = await setup();
    const template = await workflowFileRepository.createWorkflowFileMetadata({ name: "test", nodeCount: 1 });
    await send({ op: "run", id });
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    const action = { op: "decide", id, runId: repo.history(id)[0]!.id, key: "issue-1", decision: "requirement" };
    expect((await send(action)).status).toBe(400);
    expect((await send({ ...action, workflowFileId: template.id })).status).toBe(200);
    expect(repo.history(id)[0]?.result.findings[0]?.targetId).toBeTruthy();
  });

  it("isolates history, publishes updates, remembers decisions and suppresses duplicates", async () => {
    const { app, id, repo, prompts, send, path, project } = await setup();
    const reader = (await app.request("/api/events")).body!.getReader();
    expect((await send({ op: "run", id })).status).toBe(202);
    expect(await readSseEvent(reader, "automation.updated")).toMatchObject({ projectId: project.id });
    await reader.cancel();
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
    const run = repo.history(id)[0]!;
    expect(run.unread).toBe(true);
    expect(run.result.findings[0]?.decision).toBeUndefined();
    expect((await (await app.request(path)).json())[0].runs).toEqual([]);
    expect((await (await app.request(path + "?history=1")).json())[0].runs).toHaveLength(1);
    expect((await (await app.request("/api/projects/other/automations?history=1")).json())).toEqual([]);
    const action = { op: "decide", id, runId: run.id, key: "issue-1", decision: "task" };
    expect((await send(action)).status).toBe(200);
    expect((await send(action)).status).toBe(409);
    expect(repo.history(id)[0]?.result.findings[0]?.targetId).toBeTruthy();
    await send({ op: "run", id });
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    expect(prompts[1]).toContain('["issue-1","Fix","task"]');
    expect(repo.history(id)[0]).toMatchObject({ unread: false, result: { findings: [] } });
    await send({ op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("blocked"));
    expect(repo.unread(id)).toBe(1);
    await send({ op: "read", id });
    expect(repo.unread(id)).toBe(0);
    await send({ op: "delete", id });
    expect(repo.history(id)).toEqual([]);
  });

  it("rejects invalid schedules and unauthorized execution, respects pause and resume", async () => {
    const { send, repo, id } = await setup();
    for (const patch of [{ intervalMinutes: 0 }, { mode: "execute" }, { goal: " " }]) {
      expect((await send({ op: "save", id, config: { ...config, ...patch } })).status).toBe(400);
    }
    await send({ op: "enable", id, enabled: false });
    expect(repo.due("9999")).toHaveLength(0);
    await send({ op: "enable", id, enabled: true });
    expect(repo.due("9999")).toHaveLength(1);
  });

  it("supports all Local CLI presets, grants auto-approve in execute mode, and respects custom timeoutMinutes", async () => {
    const repo = createSqliteAutomationRepository();
    const calls: Array<{
      presetId: string;
      permissionMode?: string;
      extraArgs?: string;
      timeoutMs?: number;
      idleTimeoutMs?: number;
      prompt: string;
    }> = [];
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async input => {
        calls.push({
          presetId: input.presetId,
          permissionMode: input.permissionMode,
          extraArgs: input.extraArgs,
          timeoutMs: input.timeoutMs,
          idleTimeoutMs: input.idleTimeoutMs,
          prompt: input.prompt
        });
        return {
          stdout: JSON.stringify({ summary: "OK", findings: [] }),
          stderr: "", exitCode: 0, durationMs: 0, command: "", args: [], trace: [], sessionId: null
        };
      }
    });
    const post = (path: string, data: unknown) => app.request(path, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "trae", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";

    // Presets with readOnlyArgs (including agy via --settings deny rules) enforce read-only args in report mode,
    // and default Local CLI runs use a 30m idle stall guard without an arbitrary wall-clock cutoff (timeoutMs: 0).
    const agyRes = await post(path, {
      op: "save",
      config: { ...config, executorType: "local-cli", localCliPreset: "agy" }
    });
    expect(agyRes.status).toBe(200);
    const { id: agyId } = await agyRes.json();
    await post(path, { op: "run", id: agyId });
    await vi.waitFor(() => expect(repo.history(agyId)[0]?.status).toBe("succeeded"));
    expect(calls[0]).toMatchObject({
      presetId: "agy",
      permissionMode: "default",
      extraArgs: `--settings '{"permissions":{"deny":["command(*)","write_file(*)"]}}'`,
      timeoutMs: 0,
      idleTimeoutMs: 1_800_000
    });
    expect(calls[0]!.prompt).not.toContain("Time budget:");

    const created = await post(path, {
      op: "save",
      config: { ...config, executorType: "local-cli", localCliPreset: "codex", timeoutMinutes: 45 }
    });
    expect(created.status).toBe(200);
    const { id } = await created.json();
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
    expect(calls[1]).toMatchObject({
      presetId: "codex",
      permissionMode: "default",
      extraArgs: '--sandbox read-only -c approval_policy="never" --web-search live',
      timeoutMs: 2_700_000,
      idleTimeoutMs: 1_800_000
    });
    expect(calls[1]!.prompt).toContain("Time budget: 45 minutes.");

    const updated = await post(path, {
      op: "save", id, authorize: "/tmp",
      config: { ...config, mode: "execute", executorType: "local-cli", localCliPreset: "codex", timeoutMinutes: 360 }
    });
    expect(updated.status).toBe(200);
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatchObject({
      presetId: "codex",
      permissionMode: "auto-approve",
      extraArgs: "--web-search live",
      timeoutMs: 21_600_000,
      idleTimeoutMs: 1_800_000
    });
    expect(calls[2]!.prompt).toContain("Time budget: 360 minutes.");

    const claudeUpdated = await post(path, {
      op: "save", id, authorize: "/tmp",
      config: { ...config, mode: "execute", executorType: "local-cli", localCliPreset: "claude" }
    });
    expect(claudeUpdated.status).toBe(200);
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(calls[3]).toMatchObject({
      presetId: "claude",
      permissionMode: "auto-approve",
      extraArgs: undefined,
      timeoutMs: 0,
      idleTimeoutMs: 1_800_000
    });
  });

  it("accepts freeform Markdown output, surfaces regressed/updated findings on reused keys, and preserves future nextAt on re-enable", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse("2026-04-06T00:00:00.000Z"));
      const repo = createSqliteAutomationRepository();
      let step = 0;
      const app = createApp({
        enableCronScheduler: false,
        automationRepository: repo,
        localCliExecutor: async () => {
          step += 1;
          if (step === 1) {
            return {
              stdout: "## Patrol OK\nChecked 12 routes, fixed latency in trpg.go and verified tests.",
              stderr: "", exitCode: 0, durationMs: 10, command: "codex", args: [], trace: [], sessionId: null
            };
          }
          if (step === 2) {
            return {
              stdout: JSON.stringify({
                summary: "Found slow save",
                findings: [{ key: "catcrown.slow", title: "Slow save", action: "24 slow ops (max 828ms)" }]
              }),
              stderr: "", exitCode: 0, durationMs: 10, command: "codex", args: [], trace: [], sessionId: null
            };
          }
          if (step === 3) {
            // Identical finding should be suppressed
            return {
              stdout: JSON.stringify({
                summary: "No change",
                findings: [{ key: "catcrown.slow", title: "Slow save", action: "24 slow ops (max 828ms)" }]
              }),
              stderr: "", exitCode: 0, durationMs: 10, command: "codex", args: [], trace: [], sessionId: null
            };
          }
          // Same key with new regression/details must resurface
          return {
            stdout: JSON.stringify({
              summary: "Regressed",
              findings: [{ key: "catcrown.slow", title: "Slow save regressed", action: "80 slow ops (max 2100ms)" }]
            }),
            stderr: "", exitCode: 0, durationMs: 10, command: "codex", args: [], trace: [], sessionId: null
          };
        }
      });
      const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
      const project = await (await post("/api/projects", {
        name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
      })).json();
      const path = "/api/projects/" + project.id + "/automations";
      const { id } = await (await post(path, { op: "save", config })).json();

      // Pause and resume 1 hour later preserves original nextAt (06:00 UTC) instead of pushing to 07:00 UTC
      const [beforePause] = await (await app.request(path)).json();
      expect(beforePause.nextAt).toBe("2026-04-06T06:00:00.000Z");
      await post(path, { op: "enable", id, enabled: false });
      vi.setSystemTime(Date.parse("2026-04-06T01:00:00.000Z"));
      await post(path, { op: "enable", id, enabled: true });
      const [afterResume] = await (await app.request(path)).json();
      expect(afterResume.nextAt).toBe("2026-04-06T06:00:00.000Z");

      // Step 1: freeform Markdown succeeds instead of failing
      await post(path, { op: "run", id });
      await vi.waitFor(() => expect(repo.history(id)).toHaveLength(1));
      await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
      expect(repo.history(id)[0]?.result.summary).toContain("Checked 12 routes");

      // Step 2: initial finding recorded
      vi.advanceTimersByTime(1000);
      await post(path, { op: "run", id });
      await vi.waitFor(() => expect(repo.history(id)).toHaveLength(2));
      await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
      expect(repo.history(id)[0]?.result.findings).toHaveLength(1);

      // Step 3: identical finding suppressed
      vi.advanceTimersByTime(1000);
      await post(path, { op: "run", id });
      await vi.waitFor(() => expect(repo.history(id)).toHaveLength(3));
      await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
      expect(repo.history(id)[0]?.result.findings).toEqual([]);

      // Step 4: updated/regressed finding on the same stable key resurfaces
      vi.advanceTimersByTime(1000);
      await post(path, { op: "run", id });
      await vi.waitFor(() => expect(repo.history(id)).toHaveLength(4));
      await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
      expect(repo.history(id)[0]?.result.findings).toHaveLength(1);
      expect(repo.history(id)[0]?.result.findings[0]?.title).toBe("Slow save regressed");
      expect(repo.history(id)[0]?.unread).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports daily and weekly schedules, preserves nextAt on non-schedule edits, and rejects invalid schedules", async () => {
    vi.useFakeTimers();
    try {
      // 2026-04-06 is Monday. 00:30 UTC = 08:30 Asia/Shanghai
      vi.setSystemTime(Date.parse("2026-04-06T00:30:00.000Z"));
      const { app, send, path, id } = await setup();

      const savedDaily = await send({
        op: "save",
        id,
        config: {
          name: "Morning check",
          goal: "Review daily diff",
          schedule: { kind: "daily", hour: 9, minute: 0, timeZone: "Asia/Shanghai" },
          mode: "review",
          notify: "changes",
          modelConfigId: null
        }
      });
      expect(savedDaily.status).toBe(200);
      let [item] = await (await app.request(path)).json();
      expect(item.nextAt).toBe("2026-04-06T01:00:00.000Z");
      expect(item.config.schedule).toEqual({
        kind: "daily", hour: 9, minute: 0, timeZone: "Asia/Shanghai"
      });

      // Editing only the name preserves nextAt
      vi.setSystemTime(Date.parse("2026-04-06T00:45:00.000Z"));
      await send({
        op: "save",
        id,
        config: {
          name: "Renamed morning check",
          goal: "Review daily diff",
          schedule: { kind: "daily", hour: 9, minute: 0, timeZone: "Asia/Shanghai" },
          mode: "review",
          notify: "changes",
          modelConfigId: null
        }
      });
      [item] = await (await app.request(path)).json();
      expect(item.nextAt).toBe("2026-04-06T01:00:00.000Z");

      // Switching to weekly Wed/Fri 09:30 recomputes nextAt to Wed 2026-04-08 01:30 UTC
      await send({
        op: "save",
        id,
        config: {
          name: "Weekly check",
          goal: "Review weekly diff",
          schedule: { kind: "weekly", days: [5, 3], hour: 9, minute: 30, timeZone: "Asia/Shanghai" },
          mode: "report",
          notify: "always",
          modelConfigId: null
        }
      });
      [item] = await (await app.request(path)).json();
      expect(item.nextAt).toBe("2026-04-08T01:30:00.000Z");
      expect(item.config.schedule.days).toEqual([3, 5]);

      for (const badSchedule of [
        { kind: "interval", every: 0, unit: "minute" },
        { kind: "weekly", days: [], hour: 9, minute: 0 },
        { kind: "daily", hour: 25, minute: 0 },
        { kind: "daily", hour: 9, minute: 0, timeZone: "Mars/Olympus" }
      ]) {
        const res = await send({
          op: "save",
          id,
          config: {
            name: "Bad",
            goal: "Check",
            schedule: badSchedule,
            mode: "review",
            notify: "changes",
            modelConfigId: null
          }
        });
        expect(res.status).toBe(400);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists CLI trace and sessionId and turns a completed run into a reusable direct task conversation", async () => {
    const repo = createSqliteAutomationRepository();
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async (input) => {
        input.onProgress?.({
          output: "",
          sessionId: "sess-123",
          trace: [{ id: "t1", kind: "command", title: "git status", status: "succeeded", detail: "clean" }]
        });
        return {
          stdout: JSON.stringify({
            summary: "Found 1 latency spike in save flow.",
            findings: [{ key: "lat-1", title: "Save latency spike", action: "Inspect SQL query timing" }]
          }),
          stderr: "",
          exitCode: 0,
          durationMs: 1200,
          command: "codex",
          args: [],
          trace: [
            { id: "t1", kind: "command", title: "git status", status: "succeeded", detail: "clean" },
            { id: "t2", kind: "tool_call", title: "Read logs", status: "succeeded", detail: "24 slow ops" },
            { id: "usage", kind: "status", title: "Tokens · ↑ 120 · ↓ 30", status: "succeeded", usage: { total: 150 } }
          ],
          sessionId: "sess-123"
        };
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";
    const { id } = await (await post(path, {
      op: "save",
      config: { ...config, mode: "report" }
    })).json();

    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("succeeded"));
    const run = repo.history(id)[0]!;
    expect(run.result.sessionId).toBe("sess-123");
    expect(run.result.trace).toHaveLength(3);

    const first = await (await post(path, { op: "continue", id, runId: run.id })).json();
    expect(first.taskId).toBeTruthy();
    expect(first.task.mode).toBe("direct");
    expect(first.task.status).toBe("completed");

    // Seeded workflow run carries the full report, normalized usage trace, and CLI sessionId for seamless follow-up
    const { workflowRuns } = await (await app.request(`/api/tasks/${first.taskId}/workflow-runs`)).json();
    expect(workflowRuns).toHaveLength(1);
    expect(workflowRuns[0].workflowRun.status).toBe("succeeded");
    expect(workflowRuns[0].nodeRuns[0].sessionId).toBe("sess-123");
    expect(workflowRuns[0].nodeRuns[0].trace).toHaveLength(3);
    expect(workflowRuns[0].nodeRuns[0].trace[2]).toMatchObject({
      id: "attempt:1:usage",
      usage: { total: 150, model: "Codex CLI" }
    });
    expect(workflowRuns[0].nodeRuns[0].output).toContain("Found 1 latency spike in save flow.");
    expect(workflowRuns[0].nodeRuns[0].output).toContain("Save latency spike");

    const analytics = await (await app.request("/api/analytics")).json();
    expect(analytics.tasks).toContainEqual(expect.objectContaining({
      status: "completed",
      delivery: expect.objectContaining({ runs: 1, attempts: 1, retries: 0, tokens: 150, costUsd: null })
    }));

    // Repeating continue reuses the exact same task instead of creating a duplicate
    const second = await (await post(path, { op: "continue", id, runId: run.id })).json();
    expect(second.taskId).toBe(first.taskId);
  });

  it("supports cancelling a running automation, save+runNow, prose-wrapped JSON reports, and single-run read", async () => {
    const repo = createSqliteAutomationRepository();
    let callCount = 0;
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async (input) => {
        callCount += 1;
        if (callCount === 1) {
          return await new Promise((_, reject) => {
            input.signal?.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
          });
        }
        if (callCount === 2) {
          return {
            stdout: "巡检完成，结果如下：\n```json\n" + JSON.stringify({
              summary: "Parsed even with prose wrapper",
              findings: [{ key: "f1", title: "Wrapped finding", action: "Details" }]
            }) + "\n```\n以上。",
            stderr: "", exitCode: 0, durationMs: 50, command: "codex", args: [], trace: [], sessionId: null
          };
        }
        throw new Error("CLI exited with code 1: rate limit exceeded");
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";

    // Save & runNow immediately starts run #1, then cancel aborts it cleanly
    const { id } = await (await post(path, {
      op: "save", runNow: true,
      config: { ...config, mode: "report", notify: "always" }
    })).json();
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(true));
    expect((await post(path, { op: "cancel", id })).status).toBe(200);
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("cancelled"));
    expect(repo.history(id)[0]?.unread).toBe(false);

    // Run #2 parses JSON wrapped in prose
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id).find(r => r.status === "succeeded")).toBeTruthy());
    const succeededRun = repo.history(id).find(r => r.status === "succeeded")!;
    expect(succeededRun.result.summary).toBe("Parsed even with prose wrapper");

    // Run #3 fails and records classified rate-limit summary + errorDetail
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id).find(r => r.status === "failed")).toBeTruthy());
    const failedRun = repo.history(id).find(r => r.status === "failed")!;
    expect(failedRun.result.summary).toBe(
      "Local CLI hit a rate limit or quota limit. Check plan quota or switch models."
    );
    expect(failedRun.result.errorDetail).toContain("rate limit exceeded");

    // Mark only the succeeded run as read; failed run stays unread
    expect(repo.unread(id)).toBe(2);
    await post(path, { op: "read", id, runId: succeededRun.id });
    expect(repo.unread(id)).toBe(1);
  });

  it("classifies CLI timeouts, auth errors, and agent-reported blockers while preserving trace and sessionId for continue", async () => {
    const repo = createSqliteAutomationRepository();
    let scenario: "timeout" | "auth" | "reported" = "timeout";
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async () => {
        if (scenario === "timeout") {
          throw Object.assign(new Error('Local CLI "Codex CLI" timed out after 1800s'), {
            sessionId: "sess-timeout-4",
            stderr: "playwright still running",
            trace: [
              { id: "cmd-1", kind: "command" as const, title: "pnpm test:e2e", status: "running" as const }
            ]
          });
        }
        if (scenario === "auth") {
          throw new Error('Local CLI "Codex CLI" failed (exit 1): 401 Unauthorized - token expired');
        }
        return {
          stdout: JSON.stringify({ error: "VPN tunnel to staging metrics is disconnected" }),
          stderr: "",
          exitCode: 0,
          durationMs: 25,
          command: "codex",
          args: [],
          trace: [],
          sessionId: null
        };
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";
    const { id } = await (await post(path, {
      op: "save",
      config: { ...config, mode: "report", notify: "changes" }
    })).json();

    // 1) Timeout preserves exact timeout message, partial trace, and sessionId; continue carries them into task
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("failed"));
    const timedOutRun = repo.history(id)[0]!;
    expect(timedOutRun.result.summary).toBe('Local CLI "Codex CLI" timed out after 1800s');
    expect(timedOutRun.result.sessionId).toBe("sess-timeout-4");
    expect(timedOutRun.result.trace).toHaveLength(1);
    expect(timedOutRun.result.errorDetail).toContain("playwright still running");

    const continued = await (await post(path, { op: "continue", id, runId: timedOutRun.id })).json();
    const { workflowRuns } = await (await app.request(`/api/tasks/${continued.taskId}/workflow-runs`)).json();
    expect(workflowRuns[0].nodeRuns[0].sessionId).toBe("sess-timeout-4");
    expect(workflowRuns[0].nodeRuns[0].trace).toHaveLength(1);
    expect(workflowRuns[0].nodeRuns[0].output).toContain("playwright still running");

    // 2) Auth failure gives targeted authentication guidance
    scenario = "auth";
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)).toHaveLength(2));
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("failed"));
    expect(repo.history(id)[0]?.result.summary).toBe(
      "Local CLI authentication failed. Sign in again or check credentials."
    );

    // 3) Agent-reported {"error": "..."} preserves the specific blocker reason and blocked node status on continue
    scenario = "reported";
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)).toHaveLength(3));
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("blocked"));
    const blockedRun = repo.history(id)[0]!;
    expect(blockedRun.result.summary).toBe(
      "Automation reported: VPN tunnel to staging metrics is disconnected"
    );
    const blockedContinued = await (await post(path, { op: "continue", id, runId: blockedRun.id })).json();
    expect(blockedContinued.task.status).toBe("failed");
    const blockedRuns = await (await app.request(`/api/tasks/${blockedContinued.taskId}/workflow-runs`)).json();
    expect(blockedRuns.workflowRuns[0].workflowRun.status).toBe("failed");
    expect(blockedRuns.workflowRuns[0].nodeRuns[0].status).toBe("blocked");
    expect(blockedRuns.workflowRuns[0].nodeRuns[0].errorMessage).toBe(
      "Automation reported: VPN tunnel to staging metrics is disconnected"
    );
  });

  it("runs parallel multi-agent automations with read-only proposals, synthesis, and team-preserving continue", async () => {
    const repo = createSqliteAutomationRepository();
    const calls: Array<{ presetId: string; permissionMode?: string; extraArgs?: string; prompt: string }> = [];
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async (input) => {
        calls.push({
          presetId: input.presetId,
          permissionMode: input.permissionMode,
          extraArgs: input.extraArgs,
          prompt: input.prompt
        });
        if (input.prompt.includes("[Multi-Agent Parallel Synthesis]")) {
          return {
            stdout: JSON.stringify({
              status: "succeeded",
              summary: "Synthesized findings from both agents.",
              findings: [{ key: "perf-1", title: "Slow query", action: "Add index on runs" }]
            }),
            stderr: "", exitCode: 0, durationMs: 10, command: input.presetId, args: [], trace: [], sessionId: "synth-sess"
          };
        }
        return {
          stdout: `Independent report from ${input.presetId}`,
          stderr: "", exitCode: 0, durationMs: 10, command: input.presetId, args: [], trace: [], sessionId: null
        };
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";

    const saved = await post(path, {
      op: "save",
      config: {
        ...config,
        mode: "review",
        collaborationMode: "parallel",
        collaborators: [
          { executorType: "local-cli", localCliPreset: "codex", label: "Codex CLI", role: "Check backend" },
          { executorType: "local-cli", localCliPreset: "claude", label: "Claude Code", role: "Check frontend" }
        ]
      }
    });
    expect(saved.status).toBe(200);
    const { id } = await saved.json();

    expect((await post(path, { op: "run", id })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    const run = repo.history(id)[0]!;
    expect(run.status).toBe("succeeded");
    expect(run.result.collaborationMode).toBe("parallel");
    expect(run.result.executor).toBe("Codex CLI ∥ Claude Code");
    expect(run.result.summary).toBe("Synthesized findings from both agents.");
    expect(run.result.steps?.map((s) => [s.id, s.duty, s.status])).toEqual([
      ["parallel-1", "propose", "succeeded"],
      ["parallel-2", "propose", "succeeded"],
      ["synthesize", "synthesize", "succeeded"]
    ]);
    // Both parallel proposals and read-only synthesis ran in default read-only mode
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.permissionMode === "default")).toBe(true);
    const synthCall = calls.find((c) => c.prompt.includes("[Multi-Agent Parallel Synthesis]"))!;
    expect(synthCall.prompt).toContain("Independent report from codex");
    expect(synthCall.prompt).toContain("Independent report from claude");

    // Continue preserves team collaboration mode and collaborators
    const continued = await (await post(path, { op: "continue", id, runId: run.id })).json();
    expect(continued.task.collaborationMode).toBe("parallel");
    expect(continued.task.collaborators).toHaveLength(2);

    // Converting a finding into a task also preserves the team
    expect((await post(path, { op: "decide", id, runId: run.id, key: "perf-1", decision: "task" })).status).toBe(200);
    const decidedTaskId = repo.history(id)[0]!.result.findings[0]!.targetId!;
    const { tasks: projectTasks } = await (await app.request(`/api/tasks?projectId=${project.id}`)).json();
    const decidedTask = projectTasks.find((t: { id: string }) => t.id === decidedTaskId);
    expect(decidedTask.collaborationMode).toBe("parallel");
    expect(decidedTask.collaborators).toHaveLength(2);
  });

  it("enforces read-only vs write permissions and Codex sandbox across sequential handoff teams", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
    onTestFinished(() => rm(workspace, { recursive: true, force: true }));
    const repo = createSqliteAutomationRepository();
    const calls: Array<{ presetId: string; permissionMode?: string; codexSandbox?: string; args: string[]; prompt: string }> = [];
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async (input) => {
        calls.push({
          presetId: input.presetId,
          permissionMode: input.permissionMode,
          codexSandbox: input.codexSandbox,
          args: buildLocalCliInvocation(input).args,
          prompt: input.prompt
        });
        if (input.prompt.includes("[Independent Read-Only Review]")) {
          return {
            stdout: JSON.stringify({
              status: "succeeded",
              summary: "Reviewed and verified implementation.",
              findings: []
            }),
            stderr: "", exitCode: 0, durationMs: 10, command: input.presetId, args: [], trace: [], sessionId: null
          };
        }
        return {
          stdout: `Step output from ${input.presetId}`,
          stderr: "", exitCode: 0, durationMs: 10, command: input.presetId, args: [], trace: [], sessionId: "exec-sess"
        };
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: workspace
    })).json();
    const path = "/api/projects/" + project.id + "/automations";

    // Rejects development mode for automations
    expect((await post(path, {
      op: "save",
      authorize: workspace,
      config: {
        ...config,
        mode: "execute",
        collaborationMode: "development",
        collaborators: [
          { executorType: "local-cli", localCliPreset: "codex", scope: ["src"] },
          { executorType: "local-cli", localCliPreset: "claude", scope: ["tests"] }
        ]
      }
    })).status).toBe(400);

    // Rejects execute mode when no writable Local CLI exists (e.g. parallel with Model API lead)
    expect((await post(path, {
      op: "save",
      authorize: workspace,
      config: {
        ...config,
        mode: "execute",
        collaborationMode: "parallel",
        collaborators: [
          { executorType: "model-api" },
          { executorType: "local-cli", localCliPreset: "codex" }
        ]
      }
    })).status).toBe(400);

    // Rejects codexSandbox when Codex is only a read-only reviewer (Claude is the sole writer)
    expect((await post(path, {
      op: "save",
      authorize: workspace,
      config: {
        ...config,
        mode: "execute",
        codexSandbox: "danger-full-access",
        collaborationMode: "sequential",
        collaborators: [
          { executorType: "local-cli", localCliPreset: "claude", duty: "execute" },
          { executorType: "local-cli", localCliPreset: "codex", duty: "review" }
        ]
      }
    })).status).toBe(400);

    // Plan (Claude read-only) -> Execute (Codex writable with full access) -> Review (Claude read-only)
    const saved = await post(path, {
      op: "save",
      authorize: workspace,
      config: {
        ...config,
        mode: "execute",
        collaborationMode: "sequential",
        collaborators: [
          { executorType: "local-cli", localCliPreset: "claude", label: "Claude Planner", duty: "plan" },
          { executorType: "local-cli", localCliPreset: "codex", label: "Codex Builder", duty: "execute" },
          { executorType: "local-cli", localCliPreset: "claude", label: "Claude Reviewer", duty: "review" }
        ]
      }
    });
    expect(saved.status).toBe(200);
    const { id } = await saved.json();
    const listed = await (await app.request(path)).json();
    expect(listed[0].effectiveCodexSandbox).toBe("danger-full-access");

    expect((await post(path, { op: "run", id })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    const run = repo.history(id)[0]!;
    expect(run.status).toBe("succeeded");
    expect(run.result.codexSandbox).toBe("danger-full-access");
    expect(run.result.steps?.map((s) => [s.id, s.duty, s.status])).toEqual([
      ["plan", "plan", "succeeded"],
      ["execute", "execute", "succeeded"],
      ["review", "review", "succeeded"]
    ]);
    expect(calls).toHaveLength(3);
    // Plan: read-only
    expect(calls[0]!.permissionMode).toBe("default");
    expect(calls[0]!.codexSandbox).toBeUndefined();
    // Execute: auto-approve + danger-full-access sandbox + received plan output
    expect(calls[1]!.permissionMode).toBe("auto-approve");
    expect(calls[1]!.codexSandbox).toBe("danger-full-access");
    expect(calls[1]!.args).toContain("danger-full-access");
    expect(calls[1]!.prompt).toContain("Step output from claude");
    // Review: read-only + received execute output
    expect(calls[2]!.permissionMode).toBe("default");
    expect(calls[2]!.codexSandbox).toBeUndefined();
    expect(calls[2]!.prompt).toContain("Step output from codex");
  });

  it("escalates smart multi-agent automations to an upgrade agent when the primary fails", async () => {
    const repo = createSqliteAutomationRepository();
    const calls: string[] = [];
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async (input) => {
        calls.push(input.presetId);
        if (input.presetId === "claude") {
          throw new Error("Transient model error");
        }
        return {
          stdout: JSON.stringify({
            status: "succeeded",
            summary: "Recovered by powerful agent.",
            findings: []
          }),
          stderr: "", exitCode: 0, durationMs: 10, command: input.presetId, args: [], trace: [], sessionId: null
        };
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";

    const saved = await post(path, {
      op: "save",
      config: {
        ...config,
        goal: "Check lint status",
        mode: "report",
        collaborationMode: "smart",
        collaborators: [
          { executorType: "local-cli", localCliPreset: "claude", label: "Fast Claude", tier: "fast", objective: "cost", maxUpgrades: 1 },
          { executorType: "local-cli", localCliPreset: "codex", label: "Powerful Codex", tier: "powerful" }
        ]
      }
    });
    expect(saved.status).toBe(200);
    const { id } = await saved.json();

    expect((await post(path, { op: "run", id })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    const run = repo.history(id)[0]!;
    expect(run.status).toBe("succeeded");
    expect(run.result.collaborationMode).toBe("smart");
    expect(run.result.routingReason).toBeTruthy();
    expect(run.result.summary).toBe("Recovered by powerful agent.");
    expect(run.result.steps?.map((s) => [s.id, s.label, s.status])).toEqual([
      ["execute", "Fast Claude", "failed"],
      ["upgrade-1", "Powerful Codex", "succeeded"]
    ]);
    expect(calls).toEqual(["claude", "codex"]);
  });

  it("strips heavy traces from list history, serves full trace on run detail endpoint, and tracks finding lifecycle across runs", async () => {
    const prompts: string[] = [];
    let callNum = 0;
    const { app, repo, project, path, send } = await setup(false, async (input) => {
      prompts.push(input.prompt);
      callNum += 1;
      return {
        stdout: JSON.stringify({
          status: "partial",
          summary: `Patrol round ${callNum}`,
          findings: [
            { key: "gateway.restart.502", title: `502 spike #${callNum}`, action: `Saw ${callNum} 502s` }
          ]
        }),
        stderr: "",
        exitCode: 0,
        durationMs: 25,
        command: "codex",
        args: [],
        sessionId: "sess-patrol",
        trace: [
          { id: "c1", kind: "command", title: "curl /livez", status: "succeeded" },
          { id: "usage", kind: "status", title: "Tokens · ↑ 10000 (cached 8000) · ↓ 200", status: "succeeded", usage: { total: 10200, cachedInputTokens: 8000 } }
        ]
      };
    });

    const { id } = await (await send({
      op: "save",
      config: { ...config, mode: "report", notify: "changes" }
    })).json();

    // Run 1: opens finding and notifies unread.
    expect((await send({ op: "run", id })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    const list1 = await (await app.request(`${path}?history=1`)).json();
    const targetEntry = list1.find((entry: { id: string }) => entry.id === id);
    expect(targetEntry.runs[0].result.trace).toBeUndefined();
    expect(targetEntry.runs[0].result.traceCount).toBe(2);
    expect(targetEntry.runs[0].result.usage).toEqual({ total: 10200, cachedInputTokens: 8000 });
    expect(targetEntry.findingStates).toContainEqual(expect.objectContaining({
      key: "gateway.restart.502",
      status: "open",
      seenCount: 1
    }));

    // Run detail endpoint returns the full trace.
    const detail = await (await app.request(`${path}/${id}/runs/${targetEntry.runs[0].id}`)).json();
    expect(detail.result.trace).toHaveLength(2);

    // Snooze the recurring finding for 24h.
    const snoozed = await send({
      op: "finding_state",
      id,
      key: "gateway.restart.502",
      status: "snoozed",
      snoozedHours: 24
    });
    expect(snoozed.status).toBe(200);

    // Run 2: receives knownFindings in prompt, suppresses the snoozed finding, and does not re-spam unread.
    expect((await send({ op: "run", id })).status).toBe(202);
    await vi.waitFor(() => expect(repo.history(id)).toHaveLength(2));
    await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
    expect(prompts[1]).toContain("knownFindings");
    expect(prompts[1]).toContain("gateway.restart.502");
    const run2 = repo.history(id)[0]!;
    expect(run2.result.findings).toEqual([]);
    expect(run2.unread).toBe(false);
    expect(repo.listFindingStates(id)[0]?.seenCount).toBe(2);

    // Detect project defaults endpoint works on the project workspace.
    const detectRes = await app.request(`/api/projects/${project.id}/detect-defaults`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apply: false })
    });
    expect(detectRes.status).toBe(200);
    const detectedBody = await detectRes.json();
    expect(Array.isArray(detectedBody.detected.verifyCommands)).toBe(true);
  });

  it("enforces single-agent tokenBudget and guards dirty files or isolates execute automations in a worktree", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "forge-auto-ws-"));
    onTestFinished(() => rm(repoDir, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "pipe" }).toString().trim();
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    await writeFile(join(repoDir, "tracked.txt"), "base\n");
    git("add", ".");
    git("commit", "-m", "init");
    // Create a pre-existing dirty file from a concurrent user session.
    await writeFile(join(repoDir, "tracked.txt"), "user-wip\n");

    let capturedCwd = "";
    let capturedPrompt = "";
    const { repo, send } = await setup(false, async (input) => {
      capturedCwd = input.cwd ?? "";
      capturedPrompt = input.prompt;
      if (input.prompt.includes("trigger-budget")) {
        input.onProgress?.({
          output: "partial progress",
          sessionId: "sess-b",
          trace: [{ id: "usage", kind: "status", title: "Tokens", status: "succeeded", usage: { total: 5000 } }]
        });
        if (input.signal?.aborted) {
          throw new Error("aborted");
        }
        await new Promise((_, reject) => {
          input.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (input.prompt.includes("touch-dirty")) {
        await writeFile(join(repoDir, "tracked.txt"), "clobbered\n");
      }
      return {
        stdout: JSON.stringify({ status: "succeeded", summary: "Done", findings: [] }),
        stderr: "",
        exitCode: 0,
        durationMs: 10,
        command: "codex",
        args: [],
        trace: [],
        sessionId: null
      };
    }, repoDir);

    // 1) Direct mode injects dirty file protection and flags violations.
    const { id: directId } = await (await send({
      op: "save",
      authorize: repoDir,
      config: { ...config, mode: "execute", workspaceMode: "direct", goal: "touch-dirty" }
    })).json();
    expect((await send({ op: "run", id: directId })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(directId)).toBe(false));
    expect(capturedCwd).toBe(repoDir);
    expect(capturedPrompt).toContain("Concurrent Workspace Protection");
    expect(capturedPrompt).toContain("tracked.txt");
    const directRun = repo.history(directId)[0]!;
    expect(directRun.result.protectedViolationFiles).toEqual(["tracked.txt"]);
    expect(directRun.result.findings).toContainEqual(expect.objectContaining({
      key: "forge.workspace.protected_violation"
    }));

    // 2) Worktree mode executes in an isolated clean worktree and cleans it up when no diff remains.
    const { id: wtId } = await (await send({
      op: "save",
      authorize: repoDir,
      config: { ...config, mode: "execute", workspaceMode: "worktree", goal: "clean check" }
    })).json();
    expect((await send({ op: "run", id: wtId })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(wtId)).toBe(false));
    expect(capturedCwd).not.toBe(repoDir);
    expect(capturedCwd).toContain("/.forge/worktrees/task-");
    expect(repo.history(wtId)[0]?.result.worktreePath).toBeUndefined();

    // 3) Single-agent tokenBudget stops cleanly as partial.
    const { id: budgetId } = await (await send({
      op: "save",
      config: { ...config, mode: "report", tokenBudget: 2000, goal: "trigger-budget" }
    })).json();
    expect((await send({ op: "run", id: budgetId })).status).toBe(202);
    await vi.waitFor(() => expect(repo.isRunning(budgetId)).toBe(false));
    const budgetRun = repo.history(budgetId)[0]!;
    expect(budgetRun.status).toBe("partial");
    expect(budgetRun.result.summary).toContain("Token budget reached (5000/2000)");
  });

  it("converges duration timeouts with completed progress into partial reports via read-only wrap-up or trace fallback while keeping idle stalls failed", async () => {
    const repo = createSqliteAutomationRepository();
    let mode: "wrapup" | "fallback" | "idle" = "wrapup";
    const calls: Array<{ sessionId?: string | null; permissionMode?: string; extraArgs?: string }> = [];
    const app = createApp({
      enableCronScheduler: false,
      automationRepository: repo,
      localCliExecutor: async (input) => {
        calls.push({
          sessionId: input.sessionId,
          permissionMode: input.permissionMode,
          extraArgs: input.extraArgs
        });
        if (input.sessionId === "sess-patrol-4") {
          if (mode === "fallback") {
            throw new Error("wrap-up unavailable");
          }
          return {
            stdout: JSON.stringify({
              status: "succeeded",
              summary: "19 files committed and pushed (a0015b2a6). Remaining: final log replay.",
              findings: [{ key: "patrol.502", title: "Deploy switch 502s", action: "Drain connections before restart" }]
            }),
            stderr: "",
            exitCode: 0,
            durationMs: 20,
            command: "codex",
            args: [],
            trace: [{ id: "wrap-1", kind: "reasoning", title: "Summarized session", status: "succeeded" }],
            sessionId: "sess-patrol-4"
          };
        }
        if (mode === "idle") {
          throw Object.assign(new Error('Local CLI "Codex CLI" timed out after 1800s without progress'), {
            timeoutKind: "idle" as const,
            sessionId: "sess-idle",
            trace: [
              { id: "r-1", kind: "reasoning" as const, title: "Started check", status: "succeeded" as const },
              { id: "cmd-hang", kind: "command" as const, title: "playwright test", status: "running" as const }
            ]
          });
        }
        throw Object.assign(new Error('Local CLI "Codex CLI" timed out after 3600s'), {
          timeoutKind: "duration" as const,
          sessionId: "sess-patrol-4",
          trace: [
            {
              id: "r-done",
              kind: "reasoning" as const,
              title: "Gates passed",
              output: "All gates passed; 19 files pushed as a0015b2a6.",
              status: "succeeded" as const
            },
            { id: "cmd-report", kind: "command" as const, title: "write report", status: "succeeded" as const }
          ]
        });
      }
    });
    const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
    const project = await (await post("/api/projects", {
      name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: "/tmp"
    })).json();
    const path = "/api/projects/" + project.id + "/automations";
    const { id } = await (await post(path, {
      op: "save",
      authorize: "/tmp",
      config: {
        ...config,
        mode: "execute",
        executorType: "local-cli",
        localCliPreset: "codex",
        timeoutMinutes: 60
      }
    })).json();

    // 1) Duration limit after substantive progress performs a read-only session wrap-up and lands as partial
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("partial"));
    const wrappedRun = repo.history(id)[0]!;
    expect(wrappedRun.result.summary).toContain("a0015b2a6");
    expect(wrappedRun.result.findings).toEqual([
      expect.objectContaining({ key: "patrol.502", title: "Deploy switch 502s" })
    ]);
    expect(wrappedRun.result.trace?.length).toBe(3);
    expect(calls[0]).toMatchObject({ permissionMode: "auto-approve", sessionId: undefined });
    expect(calls[1]).toMatchObject({
      permissionMode: "default",
      sessionId: "sess-patrol-4",
      extraArgs: '--sandbox read-only -c approval_policy="never" --web-search live'
    });

    // 2) If read-only wrap-up fails, completed reasoning is still preserved as partial rather than discarded
    mode = "fallback";
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)).toHaveLength(2));
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("partial"));
    expect(repo.history(id)[0]?.result.summary).toContain("Time limit reached (60m)");
    expect(repo.history(id)[0]?.result.summary).toContain("a0015b2a6");

    // 3) Genuine idle stall ("without progress") still surfaces as failed
    mode = "idle";
    await post(path, { op: "run", id });
    await vi.waitFor(() => expect(repo.history(id)).toHaveLength(3));
    await vi.waitFor(() => expect(repo.history(id)[0]?.status).toBe("failed"));
    expect(repo.history(id)[0]?.result.summary).toBe(
      'Local CLI "Codex CLI" timed out after 1800s without progress'
    );
  });

  it("enforces workspace mutual exclusion between direct automations and direct tasks, guides worktree pushes, applies overrun cooldown, and preserves usage across >300 trace items", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "forge-auto-lock-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@forge.local"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Forge Test"], { cwd: repoDir });
      await writeFile(join(repoDir, "README.md"), "hello\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

      let releaseDirectAuto!: () => void;
      let directAutoStarted!: () => void;
      const directAutoGate = new Promise<void>((resolve) => { releaseDirectAuto = resolve; });
      const directAutoReady = new Promise<void>((resolve) => { directAutoStarted = resolve; });
      let worktreePrompt = "";

      const repo = createSqliteAutomationRepository();
      const app = createApp({
        enableCronScheduler: false,
        automationRepository: repo,
        localCliExecutor: async (input) => {
          if (input.prompt.includes("hold-direct-lock")) {
            directAutoStarted();
            await directAutoGate;
            const manyTrace = [
              {
                id: "usage-early",
                kind: "status" as const,
                title: "Tokens · 9000",
                status: "succeeded" as const,
                usage: { total: 9000, costUsd: 0.12, model: "gpt-5-codex" }
              },
              ...Array.from({ length: 340 }, (_, idx) => ({
                id: `cmd-${idx}`,
                kind: "command" as const,
                title: `step ${idx}`,
                status: "succeeded" as const
              }))
            ];
            input.onProgress?.({ output: "done", sessionId: "s-lock", trace: manyTrace });
            return {
              stdout: JSON.stringify({ status: "succeeded", summary: "Direct run done", findings: [] }),
              stderr: "",
              exitCode: 0,
              durationMs: 20,
              command: "codex",
              args: [],
              trace: manyTrace,
              sessionId: "s-lock"
            };
          }
          if (input.prompt.includes("worktree-push-check")) {
            worktreePrompt = input.prompt;
          }
          return {
            stdout: JSON.stringify({ status: "succeeded", summary: "OK", findings: [] }),
            stderr: "",
            exitCode: 0,
            durationMs: 10,
            command: "codex",
            args: [],
            trace: [],
            sessionId: null
          };
        }
      });

      const post = (p: string, data: unknown) => app.request(p, { method: "POST", body: JSON.stringify(data) });
      const project = await (await post("/api/projects", {
        name: "TEST-测试项目", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex", workspacePath: repoDir
      })).json();
      const autoPath = `/api/projects/${project.id}/automations`;

      // 1) Start a direct execute automation whose nextAt is already in the past (simulating overrun)
      const { id: directAutoId } = await (await post(autoPath, {
        op: "save",
        authorize: repoDir,
        config: {
          ...config,
          name: "Long Patrol",
          mode: "execute",
          workspaceMode: "direct",
          intervalMinutes: 60,
          goal: "hold-direct-lock"
        }
      })).json();
      const savedDirect = repo.list(project.id).find((a) => a.id === directAutoId)!;
      repo.save({ ...savedDirect, nextAt: new Date(Date.now() - 120_000).toISOString() });
      expect((await post(autoPath, { op: "run", id: directAutoId })).status).toBe(202);
      await directAutoReady;

      // 2) Running a non-isolated Direct Task on the same directory is blocked while direct automation runs
      const createdTask = await (await post("/api/tasks", {
        projectId: project.id,
        title: "Concurrent edit",
        body: "Edit README",
        executorType: "local-cli",
        localCliPreset: "codex",
        strategy: "quick",
        isolated: false
      })).json();
      const runTaskRes = await post(`/api/tasks/${createdTask.task.id}/run`, {});
      expect(runTaskRes.status).toBeGreaterThanOrEqual(400);
      expect(await runTaskRes.text()).toContain("Long Patrol");

      // 3) Meanwhile a worktree automation runs concurrently and receives push refspec guidance
      const { id: wtAutoId } = await (await post(autoPath, {
        op: "save",
        authorize: repoDir,
        config: {
          ...config,
          name: "Isolated Patrol",
          mode: "execute",
          workspaceMode: "worktree",
          goal: "worktree-push-check"
        }
      })).json();
      expect((await post(autoPath, { op: "run", id: wtAutoId })).status).toBe(202);
      await vi.waitFor(() => expect(repo.history(wtAutoId)[0]?.status).toBe("succeeded"));
      expect(worktreePrompt).toContain("[Isolated Git Worktree]");
      expect(worktreePrompt).toContain("git push origin HEAD:main");

      // 4) Finish the overrun direct automation: usage is preserved despite >300 trace items,
      //    and nextAt advances past finish time so it will not back-to-back rerun immediately.
      releaseDirectAuto();
      await vi.waitFor(() => expect(repo.history(directAutoId)[0]?.status).toBe("succeeded"));
      const finishedRun = repo.history(directAutoId)[0]!;
      expect(finishedRun.result.usage).toMatchObject({ total: 9000, costUsd: 0.12, model: "gpt-5-codex" });
      expect(finishedRun.result.trace?.some((item) => item.id === "usage-early")).toBe(true);
      const afterOverrun = repo.list(project.id).find((a) => a.id === directAutoId)!;
      expect(Date.parse(afterOverrun.nextAt)).toBeGreaterThan(Date.parse(finishedRun.finishedAt!) + 30 * 60_000);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it("tracks resolved findings and resolvedKeys without keeping fixed issues open, and auto-resolves clean protected violations", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "forge-auto-resolved-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "pipe" }).toString().trim();
      git("init", "-b", "main");
      git("config", "user.name", "Forge Test");
      git("config", "user.email", "test@forge.local");
      await writeFile(join(repoDir, "tracked.txt"), "baseline\n");
      git("add", "tracked.txt");
      git("commit", "-m", "init");
      await writeFile(join(repoDir, "tracked.txt"), "user-dirty\n");

      let callCount = 0;
      const { repo, send } = await setup(false, async () => {
        callCount += 1;
        if (callCount === 1) {
          await writeFile(join(repoDir, "tracked.txt"), "touched-by-run-1\n");
          return {
            stdout: JSON.stringify({
              status: "succeeded",
              summary: "Round 1 found two issues and fixed one immediately.",
              findings: [
                { key: "bug.open", title: "Open P1", action: "Needs follow-up", status: "open" },
                { key: "bug.fixed", title: "Fixed P1", action: "Fixed and verified", status: "resolved" }
              ]
            }),
            stderr: "",
            exitCode: 0,
            durationMs: 10,
            command: "codex",
            args: [],
            trace: [],
            sessionId: null
          };
        }
        return {
          stdout: JSON.stringify({
            status: "succeeded",
            summary: "Round 2 verified previous open issue is now resolved.",
            findings: [],
            resolvedKeys: ["bug.open"]
          }),
          stderr: "",
          exitCode: 0,
          durationMs: 10,
          command: "codex",
          args: [],
          trace: [],
          sessionId: null
        };
      }, repoDir);

      const { id } = await (await send({
        op: "save",
        authorize: repoDir,
        config: {
          ...config,
          mode: "execute",
          workspaceMode: "direct",
          notify: "changes",
          goal: "Patrol and verify fixes"
        }
      })).json();

      expect((await send({ op: "run", id })).status).toBe(202);
      await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
      const statesAfterRun1 = new Map(repo.listFindingStates(id).map((s) => [s.key, s]));
      expect(statesAfterRun1.get("bug.open")?.status).toBe("open");
      expect(statesAfterRun1.get("bug.fixed")?.status).toBe("resolved");
      expect(statesAfterRun1.get("forge.workspace.protected_violation")?.status).toBe("open");
      expect(repo.history(id)[0]?.unread).toBe(true);

      // Run 2 does not modify tracked.txt and resolves bug.open via resolvedKeys
      expect((await send({ op: "run", id })).status).toBe(202);
      await vi.waitFor(() => expect(repo.history(id).length).toBe(2));
      await vi.waitFor(() => expect(repo.isRunning(id)).toBe(false));
      const statesAfterRun2 = new Map(repo.listFindingStates(id).map((s) => [s.key, s]));
      expect(statesAfterRun2.get("bug.open")?.status).toBe("resolved");
      expect(statesAfterRun2.get("bug.fixed")?.status).toBe("resolved");
      expect(statesAfterRun2.get("forge.workspace.protected_violation")?.status).toBe("resolved");
      expect(repo.history(id)[0]?.unread).toBe(false);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
