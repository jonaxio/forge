import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setupWorkspace } from "./helpers.mjs";

test("project memory persists and reaches the selected local agent", async t => {
  const called = Promise.withResolvers();
  const { open, errors, context, project } = await setupWorkspace(t, ["codex"], undefined, async input => {
    called.resolve(input);
    return { stdout: "Done" };
  });
  const workspacePath = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  assert.ok((await context.request.patch("/api/projects/" + project.id, { data: { workspacePath } })).ok());
  const page = await open("/tasks", 1366);
  await page.getByRole("button", { name: "Manage Projects", exact: true }).click();
  await page.locator(".project-manager-actions button").first().click();
  await page.locator(".project-notes summary").click();
  await page.getByText("Add note", { exact: true }).click();
  await page.locator(".project-notes textarea").fill("Use compact spacing");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator(".project-manager-rename-form button[type=submit]").click();
  await page.locator(".project-notes").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  const response = await context.request.post("/api/tasks", { data: {
    projectId: project.id, title: "Toolbar", body: "Change the toolbar", strategy: "quick",
    executorType: "local-cli", localCliPreset: "codex", isolated: false
  } });
  assert.ok(response.ok());
  const { task } = await response.json();
  assert.ok((await context.request.post("/api/tasks/" + task.id + "/run", { data: {} })).ok());
  const input = await Promise.race([called.promise, new Promise(resolve => setTimeout(resolve, 5000).unref())]);
  assert.match(input.systemPrompt, /Use compact spacing/);
  assert.deepEqual(errors, []);
});

test("visual editor connects nodes by drag and keyboard at desktop and narrow widths", async t => {
  const { open, errors } = await setupWorkspace(t);
  const page = await open("/workflow-templates", 1366);
  await page.getByRole("button", { name: "New Workflow", exact: true }).click();
  await page.getByLabel("Template name", { exact: false }).first().fill("Review");
  const add = page.getByRole("button", { name: "Add Workflow Node" });
  await add.click();
  const nodes = page.locator(".builder-map button");
  await nodes.first().dragTo(nodes.last());
  assert.equal(await page.locator(".builder-map path").count(), 0);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator(".builder-parents input").press("Space");
  assert.equal(await page.locator(".builder-map path").count(), 1);
  assert.ok(await page.locator(".template-builder-panel").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.getByRole("button", { name: "Create Workflow", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Review", exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
