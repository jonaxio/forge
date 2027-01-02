import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSqliteAutomationRepository } from "@forge/db";
import { setupWorkspace, assertStableHover } from "./helpers.mjs";

test("project automation separates scheduled intake from outbound actions", async t => {
  const { context, open, project, errors } = await setupWorkspace(t);
  const imported = await context.request.post("/api/workflow-files/import", {
    data: { source: `name: "Weekly review"
scope: task
version: "1.1"
nodes:
  - id: review
    type: code
    exit:
      maxRetries: 1
      review: model
      criteria:
        - Output is non-empty
` }
  });
  assert.equal(imported.status(), 201);
  const page = await open("/settings", 1400);
  const button = name => page.getByRole("button", { name, exact: true });
  await button("Project automation").click();
  await button("Add source").click();
  const source = page.getByRole("dialog", { name: "Add source" });
  await source.locator('option[value="github"]').waitFor({ state: "attached" });
  await source.getByLabel("Rule name").fill("Weekly summary");
  await source.getByRole("combobox", { name: "Source" }).selectOption("cron");
  await source.getByRole("textbox", { name: /Requirement instructions/ }).fill("Summarize changes");
  assert.equal(await source.getByRole("checkbox").isChecked(), false);
  await button("Save source").click();
  await button("Run now").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/real Requirement/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  const { triggers } = await (await context.request.get(`/api/projects/${project.id}/triggers`)).json();
  assert.equal(triggers[0].requirementBodyTemplate, "Summarize changes");
  assert.equal(triggers[0].lastTriggeredAt, null);
  await page.setViewportSize({ width: 320, height: 850 });
  await button("Add rule").click();
  const rule = page.getByRole("dialog", { name: "Add rule" });
  await rule.locator('option[value="feishu-webhook"]').waitFor({ state: "attached" });
  await rule.getByRole("combobox", { name: "Action" }).selectOption("github-pr");
  await rule.getByText(/Save a Git workspace/).waitFor();
  await rule.getByLabel("Rule name").fill("Review alerts");
  assert.ok(await button("Save rule").isDisabled());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await rule.getByRole("combobox", { name: "Action" }).selectOption("webhook");
  await rule.getByLabel("Webhook URL").fill("https://example.invalid/events");
  await rule.getByRole("checkbox", { name: "Node awaiting review" }).check();
  await button("Save rule").click();
  await rule.waitFor({ state: "hidden" });
  await page.getByRole("article").filter({ hasText: "Weekly summary" })
    .getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await button("Run now").waitFor({ state: "detached" });
  await button("Send test").click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const { publishers } = await (await context.request.get(`/api/projects/${project.id}/publishers`)).json();
  assert.equal(publishers[0].lastPublishedAt, null);
  assert.ok(publishers[0].events.includes("node.reviewing"));
  assert.deepEqual(errors, []);
});

test("a scheduled proposal stays out of task history until accepted", async t => {
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async () => ({
    stdout: JSON.stringify({ summary: "One new issue", findings: [{ key: "i1", title: "Fix issue", action: "Check report" }] })
  }));
  const updated = await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath: "/tmp", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  });
  assert.ok(updated.ok());
  const page = await open("/tasks", 320);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Automations" }).click();
  await dialog.getByText("New automation").click();
  await dialog.getByLabel("Name", { exact: true }).fill("Watch");
  await dialog.getByLabel("Recurring goal").fill("Review issues");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.getByText("Run now", { exact: true }).click();
  await dialog.getByText("One new issue").waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(await page.locator(".codex-sidebar").getByText("Fix issue").count(), 0);
  await dialog.getByRole("button", { name: "Create task", exact: true }).click();
  await dialog.getByText("Task created").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".codex-sidebar").getByText("Fix issue").first().waitFor();
  assert.deepEqual(errors, []);
});

test("Codex automation defaults to full access and shows incomplete outcomes at both widths", async t => {
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  const calls = [];
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async input => {
    calls.push(input.codexSandbox);
    return { stdout: JSON.stringify({ status: calls.length === 1 ? "partial" : "blocked", summary: "WebKit unavailable" }) };
  });
  const updated = await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath, defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  });
  assert.ok(updated.ok());
  for (const zh of [false, true]) {
    if (zh) await context.addInitScript(() => localStorage.setItem("forge.locale", "zh"));
    const page = await open("/tasks", zh ? 320 : 1400);
    const dialog = page.getByRole("dialog");
    const button = name => dialog.getByRole("button", { name, exact: true });
    await page.getByRole("button", { name: zh ? /自动化任务/ : /Automations/ }).first().click();
    await button(zh ? "新建自动化任务" : "New automation").click();
    await dialog.getByLabel(zh ? "名称" : "Name", { exact: true }).fill(zh ? "巡检" : "Patrol");
    await dialog.getByLabel(zh ? "持续目标" : "Recurring goal").fill("Test a local page");
    const sandbox = dialog.getByRole("combobox", { name: zh ? "Codex 执行权限" : "Codex execution permissions" });
    assert.equal(await sandbox.count(), 0);
    await dialog.getByRole("radio", { name: zh ? /直接自动改/ : /Act automatically/ }).click();
    assert.equal(await sandbox.inputValue(), "danger-full-access");
    assert.equal(await sandbox.locator("option").count(), 2);
    const save = button(zh ? "保存" : "Save");
    assert.equal(await dialog.getByRole("checkbox").count(), 0);
    assert.ok(await save.isEnabled());
    await dialog.getByText(workspacePath, { exact: true }).waitFor();
    if (zh) {
      await sandbox.selectOption("workspace-write-network");
      await dialog.getByText(/可联网和监听本地端口/).waitFor();
      assert.ok(await save.isEnabled());
    }
    for (const width of [320, 1400]) {
      await page.setViewportSize({ width, height: 850 });
      await assertStableHover(save);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await save.click();
    await button(zh ? "编辑" : "Edit").click();
    assert.equal(await sandbox.inputValue(), zh ? "workspace-write-network" : "danger-full-access");
    assert.ok(await save.isEnabled());
    await button(zh ? "取消" : "Cancel").click();
    await button(zh ? "立即执行" : "Run now").click();
    const label = zh ? "环境受阻" : "Partially completed";
    await dialog.getByText(label, { exact: true }).waitFor();
    await button(zh ? "在主视图查看" : "Open full view").click();
    const stage = page.getByTestId("automation-stage-view");
    await stage.getByText(label, { exact: true }).waitFor();
    await stage.getByRole("button", { name: zh ? "重新运行" : "Retry", exact: true }).waitFor();
    await page.close();
  }
  assert.deepEqual(calls, ["danger-full-access", "workspace-write-network"]);
  assert.deepEqual(errors, []);
});

test("an offline Codex automation upgrades on save without resuming or changing earlier reports", async t => {
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  const automationRepository = createSqliteAutomationRepository();
  const calls = [];
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async input => {
    calls.push(input.codexSandbox);
    return { stdout: '{"status":"succeeded","summary":"Verified with new permissions"}' };
  }, { automationRepository });
  const updated = await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath }
  });
  assert.ok(updated.ok());
  const { executionSettings } = await (await context.request.get("/api/execution-settings")).json();
  const modelConfigId = executionSettings.modelConfigs.find(model => model.localCliPreset === "codex").id;
  const id = "offline-patrol";
  const nextAt = "2030-01-01T00:00:00Z";
  automationRepository.save({
    id, projectId: project.id, enabled: false, nextAt,
    config: { name: "Offline patrol", goal: "Verify reports", intervalMinutes: 360,
      mode: "execute", notify: "changes", modelConfigId, executorType: "local-cli",
      localCliPreset: "codex", authorizedWorkspace: workspacePath }
  });
  const timestamp = "2026-01-01T00:00:00Z";
  automationRepository.start({
    id: "offline-run", automationId: id, startedAt: timestamp, finishedAt: timestamp,
    status: "partial", unread: false,
    result: { summary: "No network", findings: [], mode: "execute", codexSandbox: "workspace-write" }
  });
  await context.addInitScript(() => localStorage.setItem("forge.locale", "zh"));
  const page = await open("/tasks", 1400);
  await page.locator(".codex-sidebar").getByText("Offline patrol", { exact: true }).click();
  const stage = page.getByTestId("automation-stage-view");
  const warning = stage.getByText(/当前仅可离线写入工作区/);
  await warning.waitFor();
  const dialog = page.getByRole("dialog");
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const read = () => automationRepository.list(project.id)[0];
  await button(stage, "编辑").click();
  const sandbox = dialog.getByRole("combobox", { name: "Codex 执行权限" });
  assert.equal(await sandbox.inputValue(), "danger-full-access");
  await dialog.getByText(/当前为「仅工作区（离线）」，保存后切换为「完全访问/).waitFor();
  await sandbox.selectOption("workspace-write-network");
  await dialog.getByText(/保存后切换为「工作区权限」/).waitFor();
  await button(dialog, "取消").click();
  assert.equal(read().config.codexSandbox, undefined);
  await warning.waitFor();
  await page.setViewportSize({ width: 320, height: 850 });
  await button(stage, "编辑").click();
  await dialog.getByText(/保存后切换为「完全访问/).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button(dialog, "保存").click();
  await dialog.waitFor({ state: "hidden" });
  await warning.waitFor({ state: "detached" });
  await stage.getByText("完全访问（关闭沙箱）", { exact: true }).waitFor();
  assert.equal(read().config.codexSandbox, "danger-full-access");
  assert.equal(read().config.authorizedWorkspace, workspacePath);
  assert.equal(read().config.modelConfigId, modelConfigId);
  assert.equal(read().enabled, false);
  assert.equal(read().nextAt, nextAt);
  assert.deepEqual(calls, []);
  await button(stage, "立即执行").click();
  await stage.getByText("Verified with new permissions").waitFor();
  assert.deepEqual(calls, ["danger-full-access"]);
  assert.equal(automationRepository.history(id).at(-1).result.codexSandbox, "workspace-write");
  assert.deepEqual(errors, []);
});

test("a running automation opens full-stage view from the sidebar and continues into a conversation", async t => {
  let releaseRun;
  const runBlocked = new Promise(resolve => { releaseRun = resolve; });
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async () => {
    await runBlocked;
    return {
      stdout: JSON.stringify({ status: "partial", summary: "Checked 42 routes. Production verification is pending.", findings: [] }),
      trace: [{ id: "step-1", kind: "command", title: "curl /health", status: "succeeded", detail: "200 OK" }],
      sessionId: "sess-e2e-1"
    };
  });
  const updated = await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath: "/tmp", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  });
  assert.ok(updated.ok());
  const page = await open("/tasks", 1400);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Automations" }).click();
  await dialog.getByText("New automation").click();
  await dialog.getByLabel("Name", { exact: true }).fill("Nightly watch");
  await dialog.getByLabel("Recurring goal").fill("Check tests");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.getByText("Run now", { exact: true }).click();
  await dialog.getByText("Running").first().waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  const sidebar = page.locator(".codex-sidebar");
  await sidebar.getByText("Nightly watch").waitFor();
  await sidebar.getByText("Scheduled").waitFor();
  await sidebar.getByText("Nightly watch").click();

  // Opens directly in the main right-hand stage without a modal popup
  assert.equal(await dialog.count(), 0);
  const stage = page.getByTestId("automation-stage-view");
  await stage.getByRole("heading", { name: "Nightly watch" }).waitFor();
  await stage.getByRole("button", { name: "Stop run" }).first().waitFor();
  const runQuery = new URL(page.url()).searchParams;
  assert.equal(runQuery.get("automation"), "1");
  assert.equal(runQuery.get("run"), "1");

  releaseRun();
  await stage.getByText("Checked 42 routes. Production verification is pending.").waitFor();
  await stage.getByText(/View execution steps/).waitFor();
  await stage.getByRole("button", { name: "Copy report", exact: true }).waitFor();
  // Stays accessible in the sidebar under Scheduled instead of disappearing after finish
  await sidebar.getByText("Nightly watch").waitFor();

  // Clicking Continue conversation opens a full direct task thread with the seeded report
  await stage.getByRole("button", { name: "Continue conversation", exact: true }).click();
  await stage.waitFor({ state: "detached" });
  const report = page.locator(".codex-automation-report");
  await report.getByRole("heading", { name: "Nightly watch" }).waitFor();
  const threadQuery = new URL(page.url()).searchParams;
  assert.ok(threadQuery.get("task"));
  assert.equal(threadQuery.has("automation"), false);
  assert.equal(threadQuery.has("run"), false);
  await report.getByText("Checked 42 routes. Production verification is pending.").waitFor();
  assert.equal(await page.getByText("Checked 42 routes. Production verification is pending.", { exact: true }).count(), 1);
  assert.equal(await report.getByText(/Automation status:|Scheduled run at/).count(), 0);
  await report.getByText("View automation goal", { exact: true }).click();
  await report.getByText("Check tests", { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 850 });
  const reportWidths = await report.evaluate(el => ({ contents: el.scrollWidth, visible: el.clientWidth }));
  assert.ok(reportWidths.contents <= reportWidths.visible, JSON.stringify(reportWidths));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.evaluate(() => localStorage.setItem("forge.locale", "zh"));
  await page.reload();
  await report.getByText("部分完成", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await sidebar.getByText(/Nightly watch/).first().waitFor();
  assert.deepEqual(errors, []);
});

test("an interrupted automation reflects its continued task through acceptance and reload", async t => {
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  const automationRepository = createSqliteAutomationRepository();
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined,
    async () => ({ stdout: "Finished the patrol" }), { automationRepository });
  const path = `/api/projects/${project.id}`;
  assert.ok((await context.request.patch(path, {
    data: { workspacePath, defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  })).ok());
  const id = "interrupted-patrol";
  automationRepository.save({
    id, projectId: project.id, enabled: false, nextAt: "2030-01-01T00:00:00Z",
    config: { name: "Patrol", goal: "Check reports", intervalMinutes: 180, mode: "execute",
      notify: "changes", modelConfigId: null, executorType: "local-cli", localCliPreset: "codex", authorizedWorkspace: workspacePath }
  });
  for (const runId of ["5", "6"]) {
    const timestamp = `2026-12-31T18:0${runId}:00Z`;
    automationRepository.start({
      id: runId, automationId: id, startedAt: timestamp, finishedAt: timestamp, status: "failed", unread: false,
      result: { summary: "Server stopped during execution. Check before retrying.", mode: "execute",
        sessionId: "saved-session", interruptedByRestart: true, findings: [] }
    });
  }
  const continued = await context.request.post(`${path}/automations`, { data: { op: "continue", id, runId: "6" } });
  assert.ok(continued.ok());
  const { taskId } = await continued.json();
  const page = await open(`/tasks?project=${project.shortId ?? project.id}&automation=${id}&run=6`, 1400);
  const stage = page.getByTestId("automation-stage-view");
  const header = stage.locator(".automation-stage-run-head");
  await header.getByText("Failed", { exact: true }).waitFor();
  assert.ok((await context.request.post(`/api/tasks/${taskId}/run`, { data: { feedback: "Finish the patrol" } })).ok());
  await header.getByText("Follow-up awaiting confirmation", { exact: true }).waitFor();
  assert.ok((await context.request.post(`/api/tasks/${taskId}/acceptance`)).ok());
  await header.getByText("Follow-up task completed", { exact: true }).waitFor();
  assert.equal(await stage.getByTestId("automation-next-steps").count(), 0);
  assert.equal(await stage.getByText(/click Continue conversation/i).count(), 0);
  assert.equal(automationRepository.getRun("6").status, "failed");

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await header.getByRole("button", { name: "Copy report" }).click();
  await header.getByText("Copied", { exact: true }).waitFor();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(report, /Follow-up task completed\s+Original run · Failed/);
  assert.doesNotMatch(report, /retry|continue conversation/i);

  await stage.getByRole("button", { name: "Manage all" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Follow-up task completed ·/).waitFor();
  await dialog.getByRole("button", { name: /Run history/ }).click();
  await dialog.getByText("Follow-up task completed", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await page.evaluate(() => localStorage.setItem("forge.locale", "zh"));
  await page.setViewportSize({ width: 320, height: 850 });
  await page.reload();
  await header.getByText("后续任务已完成", { exact: true }).waitFor();
  await stage.getByText("原执行 · 失败", { exact: true }).waitFor();
  await stage.getByRole("button", { name: "打开完整对话" }).waitFor();
  assert.ok(await stage.evaluate(el => el.scrollWidth <= el.clientWidth));
  await stage.getByRole("button", { name: "未完成", exact: true }).click();
  await stage.getByTestId("automation-next-steps").waitFor();
  assert.equal(await stage.getByRole("tab").count(), 1);
  assert.equal(new URL(page.url()).searchParams.get("run"), "5");
  assert.deepEqual(errors, []);
});

test("selecting an automation run marks only that report read and keeps it open", async t => {
  const automationRepository = createSqliteAutomationRepository();
  const { open, context, project, errors } = await setupWorkspace(t, [], undefined, undefined, { automationRepository });
  const id = "patrol";
  automationRepository.save({
    id, projectId: project.id, enabled: true, nextAt: "2030-01-01T00:00:00Z",
    config: { name: "Patrol", goal: "Check reports", intervalMinutes: 360, mode: "report", notify: "always", modelConfigId: null }
  });
  for (const number of [1, 2, 3]) {
    const timestamp = `2026-01-01T0${number}:00:00Z`;
    automationRepository.start({
      id: `run-${number}`, automationId: id, startedAt: timestamp, finishedAt: timestamp,
      status: "succeeded", unread: true, result: { summary: `Report ${number}`, findings: [], mode: "report" }
    });
  }

  const page = await open("/tasks", 1400);
  const sidebar = page.locator(".codex-sidebar");
  await sidebar.getByText("Patrol", { exact: true }).click();
  const stage = page.getByTestId("automation-stage-view");
  const runTab = number => stage.getByRole("tab", { name: new RegExp(`^#${number} `) });
  const unreadFilter = count => stage.getByRole("button", { name: `Unread (${count})`, exact: true });
  await unreadFilter(3).waitFor();
  const latestUrl = new URL(page.url());
  assert.equal(latestUrl.searchParams.get("project"), project.shortId ?? project.id);
  assert.equal(latestUrl.searchParams.get("automation"), id);
  assert.equal(latestUrl.searchParams.get("run"), "run-3");
  assert.equal(latestUrl.searchParams.has("task"), false);
  await runTab(2).click();
  await unreadFilter(2).waitFor();
  const reportUrl = page.url();
  assert.equal(new URL(reportUrl).searchParams.get("run"), "run-2");
  await page.goBack();
  await stage.getByText("Report 3", { exact: true }).waitFor();
  await unreadFilter(2).waitFor();
  assert.equal(page.url(), latestUrl.href);
  await page.goForward();
  await stage.getByText("Report 2", { exact: true }).waitFor();
  assert.equal(page.url(), reportUrl);
  await page.reload();
  await stage.getByText("Report 2", { exact: true }).waitFor();
  assert.equal(page.url(), reportUrl);
  await sidebar.getByText("2 new", { exact: true }).waitFor();
  assert.equal(await runTab(2).getAttribute("aria-selected"), "true");
  assert.equal(await runTab(2).getByText("New", { exact: true }).count(), 0);
  assert.equal(await runTab(3).getByText("New", { exact: true }).count(), 1);

  await page.setViewportSize({ width: 320, height: 850 });
  await unreadFilter(2).click();
  await runTab(1).press("Enter");
  await unreadFilter(1).waitFor();
  await stage.getByText("Report 1", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("run"), "run-1");
  assert.equal(await runTab(1).getAttribute("aria-selected"), "true");
  assert.ok(await runTab(1).evaluate(el => el === document.activeElement));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await runTab(3).click();
  await unreadFilter(0).waitFor();
  await stage.getByText("Report 3", { exact: true }).waitFor();
  assert.equal(await runTab(1).count(), 0);
  const response = await context.request.get(`/api/projects/${project.id}/automations?history=1`);
  assert.ok(response.ok());
  const [item] = await response.json();
  assert.equal(item.unread, 0);
  assert.deepEqual(item.runs.map(run => run.unread), [false, false, false]);
  assert.deepEqual(errors, []);
});

test("automation creation, pause, history and dismissal work at both widths", async t => {
  const { open, errors } = await setupWorkspace(t);
  const page = await open("/tasks", 1400);
  const trigger = page.getByRole("button", { name: "Automations" });
  const dialog = page.getByRole("dialog");
  for (const width of [1400, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await assertStableHover(trigger);
    await trigger.click();
    await dialog.getByText("New automation").click();
    await dialog.getByLabel("Name", { exact: true }).fill("Daily report " + width);
    await dialog.getByLabel("Recurring goal").fill("Suggest a new idea");
    if (width === 1400) {
      await dialog.getByRole("button", { name: "Weekly", exact: true }).click();
      await dialog.getByRole("button", { name: "09:00", exact: true }).click();
      await dialog.getByText("Weekdays at 09:00").waitFor();
    } else {
      await dialog.getByRole("button", { name: "Daily", exact: true }).click();
      await dialog.getByRole("button", { name: "18:00", exact: true }).click();
      await dialog.getByText("Daily at 18:00").waitFor();
    }
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    if (width === 1400) {
      await dialog.getByText("Weekdays at 09:00").waitFor();
    } else {
      await dialog.getByText("Daily at 18:00").waitFor();
    }
    await dialog.getByText("Pause", { exact: true }).click();
    await dialog.getByText("Resume", { exact: true }).waitFor();
    await dialog.getByText("Run history · 0").waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
  }
  assert.deepEqual(errors, []);
});

test("settings keeps rename errors local and restores sections from history", async t => {
  const { open, errors } = await setupWorkspace(t);
  const page = await open("/settings", 320);
  const name = page.locator("#settings-project-name");
  const save = page.locator(".preference-actions button[type=submit]");
  assert.ok(await save.isDisabled());
  await name.fill("   ");
  assert.ok(await save.isDisabled());
  await page.route("**/api/projects/*", route => route.request().method() === "PATCH"
    ? route.fulfill({ status: 409, json: { error: "Rename failed" } })
    : route.continue());
  await name.fill("TEST-测试项目-草稿");
  await save.click();
  await page.locator("#settings-basic").getByText("Rename failed").waitFor();
  await page.locator('[aria-controls="settings-skills"]').click();
  assert.equal(new URL(page.url()).search, "?section=skills");
  assert.equal(await page.getByText("Rename failed").count(), 0);
  await page.reload();
  await page.locator("#settings-skills").waitFor();
  await page.goBack();
  await name.waitFor();
  assert.deepEqual(errors, []);
});

test("settings imports, refreshes and confirms removal of a linked Skill", async t => {
  const skillStorageRoot = await mkdtemp(join(tmpdir(), "forge-linked-skill-"));
  t.after(() => rm(skillStorageRoot, { recursive: true, force: true }));
  let version = 0;
  const { open, errors } = await setupWorkspace(t, [], undefined, undefined, {
    skillStorageRoot,
    fetchSkillSource: async () => new Response(
      `---\nname: linked-review\ndescription: Revision ${++version}\n---\n# Review`
    )
  });
  const page = await open("/settings?section=skills", 320);
  const dialog = page.getByRole("dialog");
  const toolbar = page.locator(".skill-library-actions button");
  await toolbar.last().click();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await toolbar.first().click();
  await dialog.locator("input[type=url]").fill("https://raw.githubusercontent.com/acme/demo/main/SKILL.md");
  await dialog.locator("button[type=submit]").click();
  const row = page.locator(".skill-record").filter({ hasText: "linked-review" });
  await row.getByText("Revision 1").waitFor();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await row.getByText("Copy URL").click();
  await row.getByText("Copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    "https://raw.githubusercontent.com/acme/demo/main/SKILL.md");
  await row.getByText("Update from source").click();
  await row.getByText("Revision 2").waitFor();
  await row.getByText("View Skill").click();
  await dialog.locator("pre").waitFor();
  await dialog.getByRole("button", { name: "SKILL.md" }).click();
  await dialog.locator("pre").waitFor();
  await page.keyboard.press("Escape");
  await row.getByText("Delete Skill").click();
  await dialog.getByText("Cancel").click();
  await row.getByText("Delete Skill").click();
  await dialog.getByRole("button", { name: "Delete Skill" }).click();
  await row.waitFor({ state: "detached" });
  assert.equal(version, 2);
  assert.deepEqual(errors, []);
});

test("extension registrations survive reload and stay in their category", async t => {
  const { open, errors } = await setupWorkspace(t);
  for (const [kind, width] of [["MCP", 320], ["Plugin", 1280]]) {
    const page = await open("/settings?section=skills", width);
    const panel = page.locator("#settings-skills");
    const tab = panel.getByText(kind, { exact: true });
    await tab.click();
    const add = panel.getByRole("button", { name: "Add " + kind });
    await add.click();
    const dialog = page.getByRole("dialog");
    const name = dialog.getByLabel("Name", { exact: true });
    await name.fill("Example " + kind);
    await dialog.locator("input[type=url]").fill("https://example.org/" + "long-path-".repeat(10));
    await dialog.locator("button[type=submit]").click();
    await panel.getByText("Example " + kind, { exact: true }).waitFor();
    await page.reload();
    await tab.click();
    await panel.getByText("Example " + kind, { exact: true }).waitFor();
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    await panel.getByRole("button", { name: "Edit", exact: true }).click();
    await name.fill("Renamed " + kind);
    await dialog.locator("button[type=submit]").click();
    await panel.getByText("Renamed " + kind, { exact: true }).waitFor();
    await panel.getByText(kind === "Plugin" ? "MCP" : "Plugin", { exact: true }).click();
    await panel.getByText("Renamed " + kind).waitFor({ state: "detached" });
    await tab.click();
    const remove = panel.getByRole("button", { name: "Delete", exact: true });
    await remove.click();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await remove.click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await panel.getByText("Renamed " + kind).waitFor({ state: "detached" });
    await page.close();
  }
  assert.deepEqual(errors, []);
});

test("settings isolates workflow failures and recovers from unavailable model settings", async t => {
  const { open, context, errors } = await setupWorkspace(t);
  const fail = route => route.fulfill({ status: 503, json: { error: "Unavailable" } });
  await context.route("**/api/workflow-files*", fail);
  await context.route("**/api/execution-settings", fail);
  const page = await open("/settings?section=model", 320);
  await page.locator("#settings-model [role=alert]").waitFor();
  assert.equal(await page.locator(".model-config-guardrails").count(), 0);
  await context.unroute("**/api/execution-settings", fail);
  await page.getByText("Reload page").click();
  await page.locator(".model-config-guardrails summary").click();
  await page.locator(".model-config-guardrails input:enabled").first().waitFor();
  assert.deepEqual(errors, []);
});

test("model tiers support automatic scores, configuration defaults and task overrides", async t => {
  const { open, errors, context } = await setupWorkspace(t, ["codex", "claude"]);
  const page = await open("/settings?section=model", 1400);
  const edit = page.locator(".model-config-card-actions").first().getByText("Edit", { exact: true });
  const editor = page.getByRole("dialog");
  await assertStableHover(edit);
  await edit.click();
  const tier = editor.getByLabel("Capability tier");
  assert.equal(await tier.locator("option:checked").innerText(), "Auto (Standard)");
  await editor.getByLabel("Optional model override").fill("gpt-5.4");
  assert.equal(await tier.locator("option:checked").innerText(), "Auto (Powerful)");
  await editor.getByText(/SWE-Bench Pro/).getByText(/Updated/).waitFor();
  await tier.selectOption("fast");
  await editor.getByRole("button", { name: "Save configuration" }).click();
  await editor.waitFor({ state: "detached" });
  await edit.click();
  assert.equal(await tier.inputValue(), "fast");
  await page.keyboard.press("Escape");
  await editor.waitFor({ state: "detached" });
  assert.ok(await edit.evaluate(el => el === document.activeElement));
  const tasks = await open("/tasks", 320);
  await tasks.getByTestId("agent-picker").click();
  await tasks.getByLabel("Add role").selectOption({ label: "codex" });
  const member = tasks.locator(".agent-member").last();
  await member.locator("summary").click();
  const selection = member.getByLabel("Capability tier");
  assert.equal(await selection.locator("option:checked").innerText(), "Default (Lightweight)");
  await member.getByLabel("Model", { exact: true }).fill("claude-opus-4-6");
  assert.equal(await selection.locator("option:checked").innerText(), "Auto (Powerful)");
  await selection.selectOption("standard");
  assert.ok(await tasks.getByRole("dialog").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.evaluate(() => localStorage.setItem("forge.locale", "zh"));
  await page.setViewportSize({ width: 320, height: 850 });
  await page.reload();
  await page.locator(".model-config-card-actions").first().getByText("编辑").click();
  const zh = editor.getByLabel("能力档位");
  await zh.selectOption("");
  assert.equal(await zh.locator("option:checked").innerText(), "自动（强力）");
  assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
  await editor.getByRole("button", { name: "保存配置" }).click();
  await editor.waitFor({ state: "detached" });
  const { executionSettings } = await (await context.request.get("/api/execution-settings")).json();
  assert.equal(executionSettings.modelConfigs[0].tier, undefined);
  assert.deepEqual(errors, []);
});

test("dynamic strategy is opt-in, persists and respects manual choices", async t => {
  const { open, errors } = await setupWorkspace(t, ["dsh"]);
  const page = await open("/settings?section=model", 320);
  const panel = page.locator(".model-config-guardrails");
  const toggle = panel.getByRole("checkbox", { name: /Dynamic execution strategy/ });
  await panel.locator("summary").click();
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  await panel.locator("button[type=submit]").click();
  await panel.getByRole("status").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.reload();
  await panel.locator("summary").click();
  assert.equal(await toggle.isChecked(), true);
  const tasks = await open("/tasks", 1400);
  await tasks.getByRole("button", { name: "More settings" }).click();
  const settings = tasks.getByRole("dialog", { name: "Task settings" });
  await settings.getByLabel("Verify command").fill("pnpm test");
  await settings.getByRole("button", { name: "Apply" }).click();
  await tasks.locator(".codex-prompt-textarea").fill("Set the count limit to 6 in options.ts");
  for (const width of [1400, 320]) {
    await tasks.setViewportSize({ width, height: 850 });
    await tasks.getByText(/Optional review can be skipped/).waitFor();
    assert.ok(await tasks.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await tasks.locator(".codex-prompt-textarea").fill("Read-only. Inspect target.ts");
  await tasks.getByRole("button", { name: "Strategy, Analysis" }).click();
  await tasks.getByRole("dialog", { name: "Strategy" }).getByText("Plan only", { exact: true }).click();
  await tasks.locator(".codex-prompt-textarea").fill("Fix the code");
  await tasks.getByRole("button", { name: "Strategy, Plan only" }).waitFor();
  await toggle.uncheck();
  await panel.locator("button[type=submit]").click();
  await panel.getByRole("status").waitFor();
  await tasks.reload();
  await tasks.getByRole("button", { name: "Strategy, Quick" }).click();
  assert.equal(await tasks.getByText("Auto by goal").count(), 0);
  assert.deepEqual(errors, []);
});

test("settings loads saved timeouts, preserves empty drafts and confirms model deletion", async t => {
  const { open, context, errors } = await setupWorkspace(t);
  const response = await context.request.patch("/api/execution-settings", {
    data: { nodeTimeoutSeconds: 123, maxWorkflowDurationSeconds: 789 }
  });
  assert.ok(response.ok());
  let deletes = 0;
  await context.route("**/api/execution-settings", async route => {
    const result = await route.fetch();
    const body = await result.json();
    body.executionSettings.modelConfigs = [{
      id: "api", name: "My model", kind: "model-api", modelProvider: "deepseek", configured: true
    }];
    await route.fulfill({ response: result, json: body });
  });
  const page = await open("/settings?section=model", 1400);
  page.on("request", request => { if (request.method() === "DELETE") deletes++; });
  await page.locator(".model-config-card-actions").getByText("Delete", { exact: true }).click();
  await page.getByRole("dialog").getByText("Cancel").click();
  assert.equal(deletes, 0);
  const panel = page.locator(".model-config-guardrails");
  const inputs = panel.locator('input:not([type="checkbox"])');
  const save = panel.locator("button[type=submit]");
  await panel.locator("summary").click();
  assert.equal(await inputs.first().inputValue(), "123");
  assert.equal(await inputs.last().inputValue(), "789");
  await inputs.first().fill("");
  assert.equal(await inputs.first().inputValue(), "");
  assert.ok(await save.isDisabled());
  await inputs.first().fill("234");
  const patch = page.waitForRequest(request =>
    request.method() === "PATCH" && request.url().endsWith("/api/execution-settings"));
  await save.click();
  assert.deepEqual((await patch).postDataJSON(), { nodeTimeoutSeconds: 234 });
  await panel.getByRole("status").waitFor();
  await page.reload();
  await panel.locator("summary").filter({ hasText: "234s" }).click();
  assert.equal(await inputs.first().inputValue(), "234");
  assert.equal(await inputs.last().inputValue(), "789");
  assert.deepEqual(errors, []);
});

test("analytics shows project completion and usage shares at both widths", async t => {
  const { open, context, project } = await setupWorkspace(t);
  const at = new Date().toISOString();
  const projectId = project.id;
  await context.route("**/api/analytics", route => route.fulfill({ json: {
    requirements: [{ projectId: null, createdAt: at }],
    tasks: [
      { projectId, createdAt: at, status: "completed",
        delivery: { runs: 1, attempts: 1, retries: 0, tokens: 400, costUsd: 0.12, lastFinishedAt: at } },
      { projectId, createdAt: at, status: "completed",
        delivery: { runs: 1, attempts: 1, retries: 0, tokens: null, costUsd: null, lastFinishedAt: at } },
      { projectId, createdAt: at, status: "running",
        delivery: { runs: 1, attempts: 1, retries: 0, tokens: 400, costUsd: 0.12, lastFinishedAt: at } },
      { projectId, createdAt: at, status: "running",
        delivery: { runs: 1, attempts: 1, retries: 0, tokens: 400, costUsd: 0.12, lastFinishedAt: at } }
    ],
    usage: [{ projectId, at, model: "Alpha", total: 300 }, { projectId, at, model: "Beta", total: 100 }]
  } }));
  const page = await open("/settings", 1400);
  await page.getByRole("button", { name: "Data & analytics" }).click();
  const panel = page.locator("#settings-analytics");
  await panel.locator(".analytics-completion").first().waitFor();
  assert.deepEqual(await panel.locator("section .analytics-metrics strong").allTextContents()
    .then(values => values.slice(-4)), ["400", "$0.1200", "0 s", "100%"]);
  assert.deepEqual(await panel.locator("section .analytics-metrics small").allTextContents(), [
    "Reported for 1/2 tasks", "Reported for 1/2 tasks"
  ]);
  assert.deepEqual(await panel.locator(".analytics-completion").allTextContents(), ["50%", "—"]);
  assert.equal(await panel.locator(".analytics-completion i").evaluate(el => el.style.width), "50%");
  assert.equal(await panel.locator(".analytics-row").filter({ hasText: "Alpha" }).locator("small").innerText(), "75%");
  for (const width of [1400, 320]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
});

test("CLI discovery shows missing tools on demand and isolates edits by preset", async t => {
  const { open, context, errors } = await setupWorkspace(t, [], undefined, undefined, {
    detectedClis: ["codex", "pi", "trae", "copilot", "gemini"]
  });
  const scans = [];
  await context.route(/\/api\/local-clis(\/test)?(\?.*)?$/, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/test")) {
      return route.fulfill({ json: { ok: true, output: "ok", durationMs: 10 } });
    }
    scans.push(url.searchParams);
    const response = await route.fetch();
    const body = await response.json();
    for (const cli of body.localClis) {
      if (cli.id === "gemini") Object.assign(cli, { installed: false, resolvedPath: null });
      else if (!url.searchParams.has("includeVersion")) cli.version = "v1";
    }
    return route.fulfill({ response, json: body });
  });
  const page = await open("/settings", 1400);
  await page.getByRole("button", { name: "Model settings", exact: true }).click();
  await page.getByRole("button", { name: "+ Add model", exact: true }).click();
  const editor = page.getByRole("dialog");
  const card = id => editor.locator(".local-cli-card").filter({ hasText: new RegExp("^" + id) });
  await card("pi").getByText("v1").waitFor();
  assert.equal(await card("gemini").count(), 0);
  await editor.getByRole("button", { name: /Show missing/ }).click();
  await card("gemini").click();
  await editor.getByText(/command -v gemini/).waitFor();
  await card("codex").click();
  const path = editor.getByLabel(/Binary path override/);
  await path.fill("/mock/custom-codex");
  await card("pi").click();
  assert.equal(await path.inputValue(), "");
  await editor.getByRole("button", { name: "Test connection" }).click();
  await editor.getByText(/Last test.*Passed/).waitFor();
  await card("codex").click();
  assert.equal(await path.inputValue(), "/mock/custom-codex");
  await card("pi").click();
  await editor.getByRole("button", { name: "Rescan selected" }).click();
  await page.waitForFunction(() => !document.querySelector(".cli-selection-info button")?.disabled);
  assert.equal(scans.at(-1).get("presetId"), "pi");
  assert.equal(scans.at(-1).get("refresh"), "true");
  await editor.locator(".local-cli-card img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
  assert.deepEqual(errors, []);
});

test("model configuration keeps a custom name while switching providers and discards cancelled edits", async t => {
  const { open, errors } = await setupWorkspace(t, [], undefined, undefined, {
    detectedClis: ["codex", "dsh", "pi", "trae", "copilot"]
  });
  const page = await open("/settings", 1400);
  await page.getByRole("button", { name: "Model settings", exact: true }).click();
  const add = page.locator(".model-config-header-actions").getByRole("button", { name: "+ Add model" });
  await add.click();
  const editor = page.getByRole("dialog");
  const name = editor.locator(".model-config-name-row input");
  await name.fill("Temporary configuration");
  await editor.getByRole("radio", { name: /Model API/ }).click();
  await editor.locator("#settings-model-api").waitFor();
  await editor.getByRole("radio", { name: /Local CLI/ }).click();
  await editor.locator("#settings-local-cli").waitFor();
  await editor.locator('.local-cli-card img[src="/brand/models/codex.svg"]').waitFor();
  for (const width of [1400, 320]) {
    await page.setViewportSize({ width, height: 850 });
    for (const id of ["dsh", "pi", "trae", "copilot"]) {
      const card = editor.locator(".local-cli-card").filter({ hasText: new RegExp("^" + id) });
      await card.click();
      assert.equal(await card.getAttribute("aria-checked"), "true");
      assert.equal(await editor.getByLabel("Optional model override").isDisabled(), id === "dsh");
      assert.equal(await editor.getByLabel("Permission mode").isDisabled(), id === "pi");
    }
    assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  assert.equal(await name.inputValue(), "Temporary configuration");
  await editor.getByRole("button", { name: "Cancel" }).click();
  await add.click();
  assert.notEqual(await name.inputValue(), "Temporary configuration");
  assert.deepEqual(errors, []);
});

test("Chinese project creation keeps Browse on one line and submits a custom ID", async t => {
  const { open, context, errors } = await setupWorkspace(t);
  await context.addInitScript(() => localStorage.setItem("forge.locale", "zh"));
  const page = await open("/tasks", 1400);
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  await page.getByTestId("project-manager-open-create").click();
  const browse = page.getByRole("button", { name: "选择仓库", exact: true });
  for (const width of [1400, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await browse.waitFor();
    assert.ok(await browse.evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getBoundingClientRect().height <= button.clientHeight &&
        button.scrollWidth <= button.clientWidth && button.getBoundingClientRect().right <= innerWidth;
    }));
  }
  const folder = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await page.getByTestId("project-name-input").fill("TEST-自定义ID");
  await page.getByLabel(/项目 ID/).fill("demo-1");
  await page.getByTestId("project-workspace-input").fill(folder);
  const response = page.waitForResponse(r => r.url().endsWith("/api/projects") && r.request().method() === "POST");
  await page.getByRole("button", { name: "创建项目", exact: true }).click();
  const created = await (await response).json();
  try {
    assert.equal(created.shortId, "demo-1");
    await page.waitForURL(url => url.searchParams.get("project") === "demo-1");
    assert.deepEqual(errors, []);
  } finally {
    if (created.id) await context.request.delete("/api/projects/" + created.id);
  }
});

test("multi-agent automation can be configured, saved, and inspected at both widths", async t => {
  const calls = [];
  const { open, context, project, errors } = await setupWorkspace(t, ["codex", "claude"], undefined, async input => {
    calls.push(input.presetId);
    if (input.prompt.includes("[Multi-Agent Parallel Synthesis]")) {
      return {
        stdout: JSON.stringify({
          status: "succeeded",
          summary: "Unified multi-agent inspection summary",
          findings: [{ key: "ma-1", title: "Tighten retry limit", action: "Review retry cap" }]
        })
      };
    }
    return { stdout: `Independent note from ${input.presetId}` };
  });
  const updated = await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath: "/tmp", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  });
  assert.ok(updated.ok());

  const page = await open("/tasks", 1400);
  await page.getByRole("button", { name: /Automations/ }).first().click();
  const dialog = page.getByRole("dialog").first();
  await dialog.getByText("New automation").click();
  await dialog.getByLabel("Name", { exact: true }).fill("Parallel patrol");
  await dialog.getByLabel("Recurring goal").fill("Inspect repo from multiple angles");
  await dialog.getByRole("button", { name: "Multi-agent team", exact: true }).click();

  const teamDialog = page.getByTestId("task-model-switcher-dialog");
  await teamDialog.waitFor();
  await teamDialog.getByRole("button", { name: "Parallel", exact: true }).click();
  await teamDialog.getByRole("button", { name: "Save Models", exact: true }).click();

  const teamCard = dialog.getByTestId("automation-team-card");
  await teamCard.waitFor();
  await teamCard.getByText("Parallel").waitFor();
  for (const width of [320, 1400]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  }

  await dialog.getByRole("button", { name: "Save & run now", exact: true }).click();
  const stage = page.getByTestId("automation-stage-view");
  await stage.waitFor();
  await stage.getByText("Multi-agent steps · 3").waitFor();
  await stage.getByText("Parallel · 2 agents").waitFor();
  await stage.getByText("Unified multi-agent inspection summary", { exact: true }).first().waitFor();
  for (const width of [320, 1400]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await stage.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(errors, []);
});

test("partial automation run shows clear next steps, collapses large dirty-file warnings, and retries cleanly at both widths", async t => {
  const automationRepository = createSqliteAutomationRepository();
  let runCount = 0;
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async () => {
    runCount += 1;
    return { stdout: JSON.stringify({ status: "succeeded", summary: "Fresh retry completed", findings: [] }) };
  }, { automationRepository });
  const updated = await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath: "/tmp", defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  });
  assert.ok(updated.ok());
  const { executionSettings } = await (await context.request.get("/api/execution-settings")).json();
  const modelConfigId = executionSettings.modelConfigs.find(model => model.localCliPreset === "codex").id;
  const id = "dirty-partial-patrol";
  automationRepository.save({
    id, projectId: project.id, enabled: false, nextAt: "2030-01-01T00:00:00Z",
    config: {
      name: "Dirty partial patrol", goal: "Check production", intervalMinutes: 180,
      mode: "execute", notify: "changes", modelConfigId, executorType: "local-cli",
      localCliPreset: "codex", authorizedWorkspace: "/tmp"
    }
  });
  const dirtyFiles = Array.from({ length: 27 }, (_, index) => `internal/domain/games/example_${index}/long_path_file.go`);
  automationRepository.start({
    id: "run-5", automationId: id,
    startedAt: "2026-12-31T12:39:45.820Z", finishedAt: "2026-12-31T13:30:38.873Z",
    status: "partial", unread: false,
    result: {
      summary: "Partial patrol summary.",
      findings: [],
      mode: "execute",
      sessionId: "sess-dirty-5",
      protectedViolationFiles: dirtyFiles
    }
  });

  await context.addInitScript(() => localStorage.setItem("forge.locale", "zh"));
  const page = await open(`/tasks?project=${encodeURIComponent(project.shortId ?? project.id)}&automation=${id}&run=run-5`, 1400);
  const stage = page.getByTestId("automation-stage-view");
  await stage.getByRole("heading", { name: "Dirty partial patrol" }).waitFor();

  // Header shows unambiguous schedule status & button, and run-head action bar contains no alerts
  await stage.getByText("定时已暂停", { exact: true }).waitFor();
  await stage.getByRole("button", { name: "开启定时", exact: true }).waitFor();
  assert.equal(await stage.locator(".automation-stage-run-head .forge-alert").count(), 0);

  // Prominent next-steps guidance with exactly one Retry and one Continue conversation button
  const nextSteps = stage.getByTestId("automation-next-steps");
  await nextSteps.getByText("本轮已结束，尚有未闭环项", { exact: true }).waitFor();
  assert.equal(await stage.getByRole("button", { name: "重新运行", exact: true }).count(), 1);
  assert.equal(await nextSteps.getByRole("button", { name: "继续对话", exact: true }).count(), 1);

  // Protected dirty-file warning renders once and collapses the 27 paths behind a disclosure
  assert.equal(await stage.getByTestId("automation-run-warnings").count(), 1);
  const disclosure = stage.getByText("查看涉及的 27 个文件", { exact: true });
  await disclosure.waitFor();
  await disclosure.click();
  await stage.getByText(dirtyFiles[26], { exact: true }).waitFor();

  for (const width of [320, 1400]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await stage.evaluate(el => el.scrollWidth <= el.clientWidth), `overflow at width ${width}`);
  }

  // Clicking Retry triggers a fresh run cleanly
  await nextSteps.getByRole("button", { name: "重新运行", exact: true }).click();
  await stage.getByText("Fresh retry completed", { exact: true }).waitFor();
  assert.equal(runCount, 1);
  assert.deepEqual(errors, []);
});
