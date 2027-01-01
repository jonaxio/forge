import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setupWorkspace, assertStableHover } from "./helpers.mjs";

test("queued follow-ups can be withdrawn and the resulting CLI session can be copied", async t => {
  const gate = Promise.withResolvers();
  const calls = [];
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async input => {
    calls.push(input.prompt);
    if (calls.length === 1) await gate.promise;
    return { stdout: "Finished the work.", sessionId: "sess-handoff" };
  });
  t.after(() => gate.resolve());
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  assert.ok((await context.request.patch(`/api/projects/${project.id}`, { data: { workspacePath } })).ok());
  const created = await context.request.post("/api/tasks", { data: {
    projectId: project.id, title: "CLI handoff", body: "Review project state", strategy: "quick",
    executorType: "local-cli", localCliPreset: "codex", isolated: false
  } });
  assert.ok(created.ok());
  const { task } = await created.json();
  assert.ok((await context.request.post(`/api/tasks/${task.id}/run`, { data: {} })).ok());
  const page = await open("/tasks", 1400);
  const chat = page.getByLabel("Send message");
  const queue = page.getByRole("region", { name: "Queued follow-ups" });
  for (const text of ["Keep this instruction", "Withdraw this instruction"]) {
    await chat.fill(text);
    await chat.press("Enter");
    await queue.getByText(text, { exact: true }).waitFor();
  }
  await queue.getByRole("button", { name: "Withdraw queued instruction 2" }).click();
  await queue.getByText("Withdraw this instruction", { exact: true }).waitFor({ state: "detached" });
  await queue.getByText("Keep this instruction", { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  gate.resolve();
  await queue.waitFor({ state: "detached" });
  await page.getByText("Finished the work.", { exact: true }).last().waitFor();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy CLI resume command", exact: true }).click();
  const command = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(command, `cd '${workspacePath}' && codex resume --sandbox workspace-write --ask-for-approval on-request -- 'sess-handoff'`);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /Keep this instruction/);
  assert.doesNotMatch(calls[1], /Withdraw this instruction/);
  assert.deepEqual(errors, []);
});

test("project inspection carries selected findings and decisions through implementation and recheck", async t => {
  const calls = [];
  const replies = ["- [P0] Missing guard\n- [P1] Focus lost", "- [DONE F1] Added guard", "- [RESOLVED F1] Guard present"];
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async input => {
    calls.push(input);
    return { stdout: replies.shift() };
  });
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  assert.ok((await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath, defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  })).ok());
  const page = await open("/tasks", 1400);
  await page.getByTestId("agent-picker").click();
  const dialog = page.getByRole("dialog", { name: "Models and collaboration" });
  await dialog.getByRole("button", { name: "Solo", exact: true }).click();
  await dialog.getByRole("group", { name: "Select Models" }).getByRole("button", { name: /codex/i }).first().click();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("button", { name: "Inspect project" }).click();
  await page.getByLabel("Task prompt").press("Control+Enter");
  const list = page.locator(".task-worklist");
  await list.getByText("Pinned decisions").click();
  await list.getByLabel("Task decisions").fill("Keep the public API");
  await list.getByRole("button", { name: "Save decisions" }).click();
  await list.getByText(/1 decisions/).waitFor();
  const chat = page.getByLabel("Send message");
  await chat.fill("Implement all");
  await chat.press("Enter");
  const confirm = page.getByRole("dialog", { name: "Choose implementation scope" });
  await confirm.getByText("Implement selected (2)").waitFor();
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "detached" });
  assert.equal(calls.length, 1);
  assert.equal(await chat.inputValue(), "Implement all");
  await chat.fill("");
  await list.getByText("Select P0").click();
  await list.getByText("Implement selected (1)").click();
  await list.getByText(/Needs recheck/).waitFor();
  await page.setViewportSize({ width: 320, height: 850 });
  await list.getByRole("button", { name: "Recheck" }).click();
  await list.getByText(/Rechecked/).waitFor();
  await page.reload();
  await list.getByText(/Guard present/).waitFor();
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.match(calls[0].extraArgs, /read-only/);
  assert.match(calls[1].prompt, /Keep the public API/);
  assert.match(calls[1].prompt, /ONLY these finding IDs: F1\./);
  assert.match(calls[2].extraArgs, /read-only/);
  assert.deepEqual(errors, []);
});

test("isolated task completion auto-applies in one click, handles large diffs, conflicts, and partial success", async t => {
  const { context, project, open, errors } = await setupWorkspace(t);
  const response = await context.request.post("/api/tasks", {
    data: { projectId: project.id, title: "Update files", body: "Edit", executorType: "model-api" }
  });
  const { task } = await response.json();
  task.status = "pending_acceptance";
  task.execution = { strategy: "quick", isolated: true, pending: [], verifiedTree: "tree",
    workspace: { root: "/tmp/project", path: "/tmp/isolated", base: "abcdef123" } };
  const calls = [];
  let applyAttempt = 0;
  const rebaseGate = Promise.withResolvers();
  await context.route("**/api/tasks", route => route.fulfill({ json: { tasks: [task] } }));
  await context.route("**/api/tasks/*/workspace", async route => {
    const { action, revision } = route.request().postDataJSON();
    calls.push([action, revision]);
    if (action === "apply") {
      applyAttempt += 1;
      if (applyAttempt === 1) return route.fulfill({ status: 409, json: { error: "Apply failed" } });
      if (applyAttempt === 2) return route.fulfill({ status: 409, json: { error: 'Conflicting local changes: "a.ts"' } });
      task.execution.workspace.applied = true;
      task.updatedAt = new Date().toISOString();
    }
    if (action === "rebase") {
      await rebaseGate.promise;
      return route.fulfill({ json: { task, revision: "rebased-rev", diff: "+rebased", truncated: true, conflicts: [] } });
    }
    return route.fulfill({ json: { task, revision: "reviewed", diff: "+change", truncated: true } });
  });
  await context.route("**/api/tasks/*/acceptance", route => {
    calls.push(["complete"]);
    if (calls.filter(c => c[0] === "complete").length === 1) {
      return route.fulfill({ status: 409, json: { error: "Completion failed" } });
    }
    return route.fulfill({ json: { task: { ...task, status: "completed", updatedAt: new Date().toISOString() } } });
  });
  const page = await open("/tasks", 1400);
  const button = name => page.getByRole("button", { name, exact: true });
  await page.getByText("Not applied to project", { exact: true }).waitFor();
  const primary = page.locator(".codex-thread-header .codex-header-primary-btn");
  assert.equal(await primary.innerText(), "Apply to project and complete");
  assert.equal(await button("Mark complete only").count(), 0);
  await assertStableHover(primary);
  await primary.hover();
  await page.getByRole("tooltip").filter({ hasText: "Apply isolated changes directly" }).waitFor();

  // First click: direct apply error (no preview dialog opens).
  await primary.click();
  await page.getByText("Apply failed").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(calls, [["apply", undefined]]);

  // Second click at 320px: conflict shows live merge progress banner & button loader while rebasing, then retries apply and shows partial success if completion fails.
  await page.setViewportSize({ width: 320, height: 850 });
  const box = await primary.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320);
  await primary.click();
  const banner = page.getByTestId("merge-progress-banner");
  await banner.waitFor();
  await page.locator('[data-testid="merge-progress-banner"][data-phase="rebasing"]').waitFor();
  assert.equal(await primary.innerText(), "Syncing…");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  rebaseGate.resolve();
  await banner.waitFor({ state: "detached" });
  await page.getByText("Applied to project", { exact: true }).waitFor();
  await page.getByText("Completion failed").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  await button("Mark complete").click();
  await page.locator(".codex-thread-header").getByText("Completed").waitFor();
  assert.deepEqual(calls, [
    ["apply", undefined],
    ["apply", undefined],
    ["rebase", undefined],
    ["apply", "rebased-rev"],
    ["complete"],
    ["complete"]
  ]);
  assert.deepEqual(errors, []);
});

test("isolated task completion can leave files untouched via more menu and apply directly later", async t => {
  const { context, project, open, errors } = await setupWorkspace(t);
  const response = await context.request.post("/api/tasks", {
    data: { projectId: project.id, title: "Apply later", body: "Edit", executorType: "model-api" }
  });
  const { task } = await response.json();
  task.status = "pending_acceptance";
  task.execution = { strategy: "quick", isolated: true, pending: [], verifiedTree: "tree",
    workspace: { root: "/tmp/project", path: "/tmp/isolated", base: "abcdef123" } };
  const calls = [];
  await context.route("**/api/tasks", route => route.fulfill({ json: { tasks: [task] } }));
  await context.route("**/api/tasks/*/acceptance", route => {
    calls.push("complete");
    task.status = "completed";
    task.updatedAt = new Date().toISOString();
    return route.fulfill({ json: { task } });
  });
  await context.route("**/api/tasks/*/workspace", route => {
    const { action } = route.request().postDataJSON();
    calls.push(action);
    if (action === "apply") {
      task.execution.workspace.applied = true;
      task.updatedAt = new Date().toISOString();
    }
    return route.fulfill({ json: { task, revision: "checked", diff: "+change", truncated: true } });
  });
  await context.addInitScript(() => localStorage.setItem("forge.locale", "zh"));
  const page = await open("/tasks", 320);
  const header = page.locator(".codex-thread-header");
  await header.getByTestId("task-more-actions").click();
  const only = header.getByRole("menuitem", { name: "仅标记为已完成" });
  await only.click();
  await header.getByRole("button", { name: "应用到项目", exact: true }).click();
  await header.getByRole("button", { name: "应用到项目" }).waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(calls, ["complete", "apply"]);
  assert.deepEqual(errors, []);
});

test("acceptance shows the latest document diff and requires renewed confirmation", async t => {
  const { context, project, open, errors } = await setupWorkspace(t);
  const response = await context.request.post("/api/tasks", {
    data: { projectId: project.id, title: "Update docs", body: "Review", executorType: "model-api" }
  });
  const { task } = await response.json();
  task.status = "pending_acceptance";
  const snapshot = Promise.withResolvers();
  await context.route("**/api/tasks", async route => {
    await snapshot.promise;
    await route.fulfill({ json: { tasks: [task] } });
  });
  const revisions = [];
  await context.route("**/api/tasks/*/acceptance", route => {
    const revision = route.request().postDataJSON()?.reviewedRevision;
    revisions.push(revision);
    if (revision === "second") return route.fulfill({ json: { task: { ...task, status: "completed" } } });
    const next = revision ? "second" : "first";
    return route.fulfill({ status: 409, json: { error: "Code changed since verification.", review: {
      revision: next, action: "manual", files: ["docs/guide.md"], diff: "-original\n+" + next, truncated: false
    } } });
  });
  const page = await open("/tasks", 1400);
  await page.getByText("Loading tasks…").waitFor();
  snapshot.resolve();
  await page.locator(".codex-thread-list").getByText("Update docs").waitFor();
  assert.notEqual(new URL(page.url()).searchParams.get("task"), "new");
  await page.getByRole("button", { name: "Mark complete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Files changed after verification" });
  await dialog.getByText("docs/guide.md").waitFor();
  await dialog.getByText("+first").waitFor();
  const confirm = dialog.getByRole("button", { name: "Confirm version and complete" });
  await confirm.click();
  await dialog.getByText("+second").waitFor();
  await page.setViewportSize({ width: 320, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await confirm.click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(revisions, [undefined, "first", "second"]);
  assert.deepEqual(errors, []);
});

test("resume a failed direct step after reload without repeating successful steps", async t => {
  const calls = [];
  const { context, project, open, errors } = await setupWorkspace(t, ["dsh"], undefined, undefined, {
    taskWorkflowNodeExecutor: async ({ node }) => {
      calls.push(node.id);
      if (calls.length === 2) throw new Error("Interrupted");
      return "Delivered " + node.id;
    }
  });
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  await context.request.patch("/api/projects/" + project.id, { data: { workspacePath } });
  const response = await context.request.post("/api/tasks", { data: {
    projectId: project.id, title: "Resume handoff", body: "Inspect", strategy: "quick", collaborationMode: "sequential",
    collaborators: ["Inspect", "Improve", "Review"].map(role => ({ role, executorType: "local-cli", localCliPreset: "dsh" }))
  } });
  const { task } = await response.json();
  const started = await context.request.post("/api/tasks/" + task.id + "/run", { data: { maxRetries: 0 } });
  assert.equal(started.status(), 201);
  const page = await open("/tasks", 1400);
  const resume = page.getByRole("button", { name: "Resume failed step", exact: true });
  await resume.waitFor();
  await page.reload();
  await resume.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Retry step 2 of 3/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(calls, ["step-1", "step-2"]);
  await page.setViewportSize({ width: 320, height: 850 });
  await resume.click();
  await dialog.getByRole("button", { name: "Resume failed step" }).click();
  await page.getByRole("button", { name: "Mark complete", exact: true }).waitFor();
  assert.deepEqual(calls, ["step-1", "step-2", "step-2", "step-3"]);
  assert.equal(await page.locator(".codex-chat-turn").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(errors, []);
});

test("failed task recovery distinguishes stopped handoffs and preserves text follow-ups", async t => {
  const { context, project, open, errors } = await setupWorkspace(t);
  const response = await context.request.post("/api/tasks", {
    data: { projectId: project.id, title: "Resume work", body: "Edit", executorType: "model-api" }
  });
  const { task } = await response.json();
  task.status = "failed";
  const workflowRun = {
    id: "failed-run", taskId: task.id, workflowFileId: "direct-task", status: "failed",
    createdAt: task.createdAt, updatedAt: task.updatedAt, executorAssignments: {}
  };
  const nodeRuns = ["failed", "queued"].map((status, sortOrder) => ({
    id: "node-" + sortOrder, nodeId: "step-" + (sortOrder + 1), workflowRunId: workflowRun.id,
    status, sortOrder, dependsOn: [], createdAt: task.createdAt, updatedAt: task.updatedAt,
    errorMessage: sortOrder === 0 ? 'Workflow Node "step-1" timed out after 600s (exhausted 0 retries)' : null,
    reviewFeedback: sortOrder === 0 ? "Only adjust the toolbar" : null
  }));
  await context.route("**/api/tasks", route => route.fulfill({ json: { tasks: [task] } }));
  await context.route("**/api/tasks/*/workflow-runs", route =>
    route.fulfill({ json: { workflowRuns: [{ workflowRun, nodeRuns }] } }));
  const feedback = [];
  await context.route("**/api/tasks/*/run", route => {
    feedback.push(route.request().postDataJSON().feedback);
    return route.fulfill({ json: { queued: true, task } });
  });
  const page = await open("/tasks", 1400);
  await page.getByText(/600s time limit/).first().waitFor();
  await page.getByText("This run stopped before this step started.").waitFor();
  assert.equal(await page.getByText("Waiting for upstream models to complete...").count(), 0);
  const retry = name => Promise.all([
    page.waitForResponse("**/api/tasks/*/run"),
    page.getByRole("button", { name, exact: true }).click()
  ]);
  await retry("Check changes and retry");
  assert.match(feedback[0], /Inspect existing changes/);
  nodeRuns.pop();
  nodeRuns[0].errorMessage = "Connection failed";
  await page.reload();
  await retry("Retry");
  assert.equal(feedback[1], "Only adjust the toolbar");
  assert.deepEqual(errors, []);
});

test("parallel work shows the actual handoff, then addresses a single proposal author for one turn", async t => {
  const proposals = Promise.withResolvers();
  const synthesis = Promise.withResolvers();
  const calls = [];
  const { context, project, open, errors } = await setupWorkspace(t, ["codex", "claude"], undefined, async input => {
    calls.push(input);
    if (calls.length <= 2) {
      await proposals.promise;
      return { stdout: "Proposal from " + input.presetId };
    }
    if (calls.length === 3) {
      await synthesis.promise;
      return { stdout: "Unified plan" };
    }
    return { stdout: "Follow-up from " + input.presetId };
  });
  t.after(() => { proposals.resolve(); synthesis.resolve(); });
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  assert.ok((await context.request.patch("/api/projects/" + project.id, {
    data: { workspacePath, defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
  })).ok());
  const page = await open("/tasks", 1440);
  const button = name => page.getByRole("button", { name, exact: true });
  await page.getByLabel("Task prompt").fill("Inspect the search behavior");
  const handoff = button("Agent handoff");
  await handoff.click();
  const dialog = page.getByRole("dialog", { name: "Models and collaboration" });
  await dialog.getByRole("button", { name: "Handoff", pressed: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await handoff.evaluate(el => el === document.activeElement));
  await button("Parallel proposals").click();
  await dialog.getByLabel("Focus for codex").fill("Trace race");
  await dialog.getByLabel("Focus for claude").fill("Plan regression test");
  await dialog.getByRole("button", { name: "Apply" }).click();
  const plan = page.getByRole("region", { name: "Team assignments" });
  await plan.getByText(/codex synthesizes/).waitFor();
  assert.match(await plan.innerText(), /Plan regression test/);
  await page.getByLabel("Task prompt").press("Control+Enter");
  const grid = page.locator(".codex-parallel-grid");
  await grid.getByText("Trace race").waitFor();
  await grid.getByText("Plan regression test").waitFor();
  const recipient = page.getByLabel("Send this turn to");
  assert.equal(await recipient.count(), 0);
  proposals.resolve();
  await page.getByText("codex is synthesizing").waitFor();
  await page.getByText("2/2 proposals ready").waitFor();
  synthesis.resolve();
  await page.getByText("Final result").waitFor();
  await page.getByText("Unified plan", { exact: true }).waitFor();
  assert.equal(await grid.count(), 0);
  assert.equal(await recipient.inputValue(), "");
  await page.getByRole("group", { name: "Agent results" }).getByRole("button", { name: /claude/ }).click();
  await page.getByText("Proposal from claude").waitFor();
  assert.equal(await recipient.inputValue(), "");
  await recipient.selectOption({ index: 2 });
  await page.setViewportSize({ width: 320, height: 850 });
  const chat = page.getByLabel("Send message");
  await chat.fill("Clarify the test");
  assert.ok(await page.getByTestId("task-chat-composer").evaluate(el => el.scrollWidth <= el.clientWidth));
  await chat.press("Enter");
  await page.getByText("Follow-up from claude", { exact: true }).waitFor();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].presetId, "claude");
  assert.match(calls[3].prompt, /Clarify the test/);
  assert.match(calls[3].extraArgs, /Read/);
  assert.equal(await recipient.inputValue(), "");
  assert.equal(await recipient.locator("option").count(), 3);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(errors, []);
});

test("threads group by status and agent results can be inspected without losing the overview", async t => {
  const { context, project, open, errors } = await setupWorkspace(t);
  const timestamp = "2026-12-18T10:00:00.000Z";
  const tasks = ["completed", "running", "failed", "pending_acceptance", "cancelled", "init"].map(status => ({
    id: status, status, projectId: project.id, mode: "direct", title: "Thread " + status,
    body: "Inspect proposals", requirementId: "direct:" + project.id, sourceItemId: status,
    createdAt: timestamp, updatedAt: timestamp, executorLabel: "Alpha + Beta", executorType: "model-api",
    collaborationMode: "parallel", collaborators: ["Alpha", "Beta"].map(label => ({ id: label, label, executorType: "model-api" })),
    dependsOn: [], deletedAt: null
  }));
  const nodeRuns = ["parallel-1", "parallel-2", "synthesize"].map((nodeId, sortOrder) => ({
    id: "node-" + sortOrder, nodeId, workflowRunId: "run", status: "succeeded", sortOrder,
    output: ["First proposal", "Second proposal", "Combined result"][sortOrder],
    dependsOn: [], createdAt: timestamp, updatedAt: timestamp
  }));
  const workflowRun = {
    id: "run", taskId: "completed", workflowFileId: "direct-task", status: "succeeded",
    createdAt: timestamp, updatedAt: timestamp,
    executorAssignments: Object.fromEntries(nodeRuns.map(({ nodeId }, i) =>
      [nodeId, { executorLabel: i === 1 ? "Beta" : "Alpha", executorType: "model-api" }]))
  };
  await context.route("**/api/tasks", route => route.fulfill({ json: { tasks } }));
  const handoff = {
    workflowRun: {
      ...workflowRun, id: "handoff", createdAt: "2026-12-18T11:00:00.000Z",
      executorAssignments: { "step-1": { executorLabel: "Gamma" }, "step-2": { executorLabel: "Delta" } }
    },
    nodeRuns: nodeRuns.slice(0, 2).map((node, i) => ({
      ...node, id: "step-" + i, nodeId: "step-" + (i + 1), workflowRunId: "handoff",
      output: i === 0 ? "Draft" : "Reviewed draft"
    }))
  };
  await context.route("**/api/tasks/completed/workflow-runs", route =>
    route.fulfill({ json: { workflowRuns: [{ workflowRun, nodeRuns }, handoff] } }));
  const page = await open("/tasks", 1400);
  const list = page.locator(".codex-thread-list");
  await list.getByText("Thread completed", { exact: true }).waitFor();
  assert.deepEqual(await list.locator(".thread-group-heading").allTextContents(),
    ["Needs attention3", "In progress1", "Completed1", "Cancelled1"]);
  const filters = page.getByRole("group", { name: "Filter tasks" });
  for (const [label, status] of [["In progress", "running"], ["Completed", "completed"]]) {
    await filters.getByRole("button", { name: label }).click();
    await list.getByText("Thread " + status, { exact: true }).waitFor();
    assert.equal(await list.locator(".codex-thread-item").count(), 1);
  }
  await filters.getByRole("button", { name: "All" }).click();
  await page.getByLabel("Search tasks").fill("completed");
  assert.equal(await list.locator(".codex-thread-item").count(), 1);
  await list.getByText("Thread completed", { exact: true }).click();
  const turns = page.locator(".codex-chat-turn");
  const results = turns.first().getByRole("group", { name: "Agent results" });
  const cards = turns.first().locator(".codex-node-card");
  await results.waitFor();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /Combined result/);
  await results.getByRole("button", { name: "Overview" }).click();
  assert.equal(await cards.count(), 3);
  await results.getByRole("button", { name: /Beta/ }).click();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /Second proposal/);
  assert.equal(await turns.last().locator(".codex-node-card").count(), 1);
  assert.match(await turns.last().locator(".codex-node-card").innerText(), /Reviewed draft/);
  await turns.last().getByRole("button", { name: "Overview" }).click();
  assert.equal(await turns.last().locator(".codex-node-card").count(), 2);
  await turns.last().getByRole("button", { name: /Delta/ }).click();
  assert.match(await turns.last().locator(".codex-node-card").innerText(), /Reviewed draft/);
  assert.match(await cards.innerText(), /Second proposal/);
  await page.setViewportSize({ width: 320, height: 850 });
  const details = turns.first().getByRole("button", { name: "Outputs & checks" });
  await details.click();
  const panel = page.getByRole("complementary", { name: "Outputs & checks" });
  await panel.getByText("No automated checks recorded for this run").waitFor();
  await panel.getByText("View output").first().click();
  await panel.getByText("First proposal").waitFor();
  assert.equal(await panel.getByText("Reviewed draft").count(), 0);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  assert.ok(await details.evaluate(el => el === document.activeElement));
  await results.getByRole("button", { name: /Synthesis/ }).click();
  assert.match(await cards.innerText(), /Combined result/);
  await results.getByRole("button", { name: "Overview" }).click();
  assert.equal(await cards.count(), 3);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(errors, []);
});

test("direct tasks stay in Task Mode across live updates and mode switches", async (t) => {
  const { context, open, baseURL, project, errors } = await setupWorkspace(t);
  const tasks = await open("/tasks", 1400);
  const board = await open("/main", 320);
  const title = "Check workflow output";
  const created = await context.request.post("/api/tasks", {
    data: { title, body: "Inspect the result", projectId: project.id, executorType: "model-api" }
  });
  assert.equal(created.status(), 201);
  const { task } = await created.json();
  const row = tasks.locator(".codex-thread-list").getByText(title, { exact: true });
  const card = board.locator("#task-board").getByText(title, { exact: true });
  await row.waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(await board.evaluate(() => document.documentElement.scrollWidth), 320);
  const history = tasks.waitForResponse(response =>
    response.url() === baseURL + "/api/tasks/" + task.id + "/workflow-runs"
  );
  await row.click();
  assert.equal((await history).status(), 200);
  assert.match(project.shortId, /^[a-z]{8}$/);
  assert.ok(task.taskNumber > 1_000_000_000);
  const shortUrl = `${baseURL}/tasks?project=${project.shortId}&task=${task.taskNumber}`;
  await tasks.waitForURL(shortUrl);
  const linked = await open(`/tasks?project=${project.id}&task=${task.id}`, 1400);
  await linked.waitForURL(shortUrl);
  await linked.getByTestId("new-task-button").click();
  await linked.waitForURL(`${baseURL}/tasks?project=${project.shortId}&task=new`);
  await linked.goto(shortUrl);
  await linked.reload();
  await linked.getByRole("heading", { name: title, exact: true }).waitFor();
  await linked.close();
  await tasks.setViewportSize({ width: 320, height: 850 });
  const heading = tasks.getByRole("heading", { name: title, exact: true });
  await heading.waitFor();
  assert.ok(await heading.evaluate(element => element.clientWidth >= element.scrollWidth));
  assert.equal(await tasks.evaluate(() => document.documentElement.scrollWidth), 320);

  // Sample the first frame so the assertion doesn't race a short transition.
  async function switchesWithMotion(trigger, target) {
    return trigger.evaluate(async (button, selector) => {
      button.click();
      await new Promise(requestAnimationFrame);
      return document.querySelector(selector).getAnimations().some(animation =>
        animation.effect.getKeyframes().some(frame => frame.translate)
      );
    }, target);
  }
  const workflow = tasks.getByRole("button", { name: "Workflow Mode", exact: true });
  const taskMode = tasks.getByRole("button", { name: "Task Mode", exact: true });
  assert.equal(await switchesWithMotion(tasks.getByTestId("new-task-button"), ".codex-stage-primary"), true);
  assert.equal(await switchesWithMotion(workflow, ".studio-hero"), true);
  assert.equal(await tasks.locator("#task-board").count(), 0);
  await tasks.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await switchesWithMotion(taskMode, ".studio-hero"), false);
  assert.equal(await switchesWithMotion(row, ".codex-stage-primary"), false);
  await heading.waitFor();

  const deleted = await context.request.delete("/api/tasks/" + task.id);
  assert.equal(deleted.status(), 200);
  assert.deepEqual(await deleted.json(), { ok: true });
  await row.waitFor({ state: "detached" });
  await board.getByRole("button", { name: "Task Mode", exact: true }).click();
  await board.waitForURL(url => url.pathname === "/tasks");
  await board.getByTestId("new-task-button").waitFor();
  assert.equal(await board.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(errors, []);
});

test("reconnecting Task Mode reconciles missed direct task events without a reload", async (t) => {
  const { server, context, open, baseURL, project, errors } = await setupWorkspace(t);
  let stream;
  server.on("request", (request) => {
    if (request.url === "/api/events") stream = request.socket;
  });
  const page = await open("/tasks", 1400);
  const thread = title => page.locator(".codex-thread-list").getByText(title, { exact: true });
  async function createTask(title) {
    const response = await context.request.post("/api/tasks", {
      data: { title, body: "Inspect", projectId: project.id, executorType: "model-api" }
    });
    assert.equal(response.status(), 201);
    return (await response.json()).task;
  }
  await createTask("Keep this task");
  const removed = await createTask("Remove while disconnected");
  await thread(removed.title).waitFor();
  await thread("Keep this task").waitFor();

  const connected = page.waitForResponse(response => response.url() === baseURL + "/api/events");
  stream.destroy();
  const deleted = await context.request.delete("/api/tasks/" + removed.id);
  assert.equal(deleted.status(), 200);
  await createTask("Added while disconnected");
  assert.equal((await connected).status(), 200);
  await thread(removed.title).waitFor({ state: "detached" });
  await thread("Added while disconnected").waitFor();
  await thread("Keep this task").waitFor();
  assert.deepEqual(errors, []);
});

test("execution trace keeps thinking visible while collapsing command batches until clicked at desktop and 320px", async (t) => {
  const longThought =
    "Checking workspace patrol logs and keeping existing uncommitted files untouched while verifying multilingual SEO routes and PWA manifest endpoints.";
  const { open, context, project, errors } = await setupWorkspace(t, ["codex"], undefined, async () => ({
    stdout: "Patrol finished cleanly.",
    trace: [
      {
        id: "r1",
        kind: "reasoning",
        title: "Inspecting workspace state first.",
        output: "Inspecting workspace state first.",
        status: "succeeded"
      },
      {
        id: "c1",
        kind: "command",
        title: "Shell: git status --short",
        output: "M README.md",
        status: "succeeded"
      },
      {
        id: "c2",
        kind: "command",
        title: "Shell: ls output/patrol-missing",
        output: "No such file or directory",
        status: "failed"
      },
      {
        id: "t1",
        kind: "tool_call",
        title: "web_search: https://example.com/livez",
        status: "succeeded"
      },
      {
        id: "r2",
        kind: "reasoning",
        title: `${longThought.slice(0, 88)}…`,
        output: longThought,
        status: "succeeded"
      }
    ]
  }));
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  assert.ok(
    (
      await context.request.patch("/api/projects/" + project.id, {
        data: { workspacePath, defaultExecutorType: "local-cli", defaultLocalCliPreset: "codex" }
      })
    ).ok()
  );

  const page = await open("/tasks", 1400);
  const prompt = page.getByLabel("Task prompt");
  await prompt.fill("Run online patrol. " + longThought.repeat(3));
  await prompt.press("Control+Enter");

  const traceBox = page.getByTestId("node-execution-trace");
  await traceBox.getByText("Inspecting workspace state first.").waitFor();
  await traceBox.getByText(longThought).waitFor();

  const threadWidths = () => page.evaluate(() =>
    [".codex-chat-stream", ".codex-chat-bubble.is-user", ".codex-chat-bubble.is-assistant", ".codex-chat-composer-box"]
      .map(selector => document.querySelector(selector).offsetWidth)
  );
  const desktop = await threadWidths();
  await page.setViewportSize({ width: 2000, height: 850 });
  const wide = await threadWidths();
  assert.ok(wide.every((width, index) => width > desktop[index]), `Expected ${desktop} to grow, got ${wide}`);

  const opsGroup = traceBox.getByTestId("trace-ops-group");
  await opsGroup.getByText(/Ran 3 operations/).waitFor();
  assert.equal(await traceBox.getByText("Shell: git status --short").isVisible(), false);
  assert.equal(await traceBox.getByText("M README.md").isVisible(), false);

  await opsGroup.locator("summary.codex-trace-ops-summary").click();
  assert.equal(await traceBox.getByText("Shell: git status --short").isVisible(), true);
  assert.equal(await traceBox.getByText("M README.md").isVisible(), false);

  await opsGroup.locator("summary.codex-trace-op-summary").first().click();
  assert.equal(await traceBox.getByText("M README.md").isVisible(), true);

  await page.setViewportSize({ width: 320, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.ok(await traceBox.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
});

test("marking a main-directory task complete finishes in one click without forcing a re-run, and review dialogs prioritize completion", async t => {
  const { context, project, open, errors } = await setupWorkspace(t);
  const firstRes = await context.request.post("/api/tasks", {
    data: { projectId: project.id, title: "Main dir task", body: "Inspect", executorType: "model-api" }
  });
  const { task: mainDirTask } = await firstRes.json();
  mainDirTask.status = "pending_acceptance";
  mainDirTask.execution = {
    strategy: "quick",
    isolated: false,
    pending: [],
    directory: "/tmp/shared-repo",
    verifiedTree: "old-tree"
  };

  const secondRes = await context.request.post("/api/tasks", {
    data: { projectId: project.id, title: "Worktree review task", body: "Inspect", executorType: "model-api" }
  });
  const { task: reviewTask } = await secondRes.json();
  reviewTask.status = "pending_acceptance";

  const acceptancePayloads = [];
  let runCalls = 0;
  await context.route("**/api/tasks", route =>
    route.fulfill({ json: { tasks: [mainDirTask, reviewTask] } })
  );
  await context.route("**/api/tasks/*/run", route => {
    runCalls += 1;
    return route.fulfill({ status: 500, json: { error: "Should not re-run" } });
  });
  await context.route("**/api/tasks/*/acceptance", route => {
    const raw = route.request().postData();
    const body = raw ? JSON.parse(raw) : {};
    const url = route.request().url();
    acceptancePayloads.push(body);
    if (url.includes(mainDirTask.id)) {
      assert.equal(body.force, true);
      mainDirTask.status = "completed";
      mainDirTask.updatedAt = new Date(Date.now() + 1000).toISOString();
      return route.fulfill({ json: { task: mainDirTask } });
    }
    if (body.force && body.reviewedRevision === "rev-rerun") {
      reviewTask.status = "completed";
      reviewTask.updatedAt = new Date(Date.now() + 2000).toISOString();
      return route.fulfill({ json: { task: reviewTask } });
    }
    return route.fulfill({
      status: 409,
      json: {
        error: "Code changed since verification.",
        review: {
          revision: "rev-rerun",
          action: "rerun",
          files: ["src/index.ts"],
          diff: "-before\n+after",
          truncated: false
        }
      }
    });
  });

  const page = await open("/tasks", 1400);
  await page.locator(".codex-thread-list").getByText("Main dir task").click();
  await page.getByRole("button", { name: "Mark complete", exact: true }).click();
  await page.locator(".codex-thread-header").getByText("Completed").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(runCalls, 0);

  await page.locator(".codex-thread-list").getByText("Worktree review task").click();
  await page.getByRole("button", { name: "Mark complete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Files changed after verification" });
  const primary = dialog.locator(".forge-btn--ember");
  assert.equal(await primary.innerText(), "Mark complete anyway");
  await primary.click();
  await dialog.waitFor({ state: "detached" });
  await page.locator(".codex-thread-header").getByText("Completed").waitFor();
  assert.equal(runCalls, 0);
  assert.deepEqual(acceptancePayloads, [
    { force: true },
    {},
    { reviewedRevision: "rev-rerun", force: true }
  ]);
  assert.deepEqual(errors, []);
});
