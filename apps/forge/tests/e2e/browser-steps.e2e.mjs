import assert from "node:assert/strict";
import { test } from "node:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { capturePreview, previewDir } from "../../dist/workspace/task-preview.js";
import { setupWorkspace } from "./helpers.mjs";

test("browser verification follows a user action in the bundled console at both widths", async t => {
  const { baseURL } = await setupWorkspace(t, ["codex"]);
  const preview = await capturePreview({ previewUrl: baseURL + "/tasks",
    previewSelector: "click: .project-manage-button\nvisible: .project-manager-modal" }, "after");
  if (preview.after) t.after(() => Promise.all(["desktop", "mobile"].map(device =>
    rm(join(previewDir, preview.after + "-" + device + ".jpg"), { force: true }))));
  assert.equal(preview.checked, true, JSON.stringify(preview.errors));
  assert.equal(preview.steps.length, 4);
});
