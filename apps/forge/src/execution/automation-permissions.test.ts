import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AutomationBlocked, checkCodexPermissions } from "./automation-permissions.js";

describe("Codex automation preflight", () => {
  it.each([
    "--sandbox danger-full-access", "-sread-only", "--yolo", "--add-dir /tmp",
    "--dangerously-bypass-approvals-and-sandbox", "--config=sandbox_mode=read-only",
    '-c "sandbox_workspace_write.network_access=true"', "-capproval_policy=never"
  ])("rejects model permission overrides in %s", async args => {
    await expect(checkCodexPermissions(tmpdir(), args)).rejects.toThrow(/conflicting/);
  });

  it("only requires an accessible working directory before starting Codex", async ({ onTestFinished }) => {
    const cwd = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const file = join(cwd, ".agents");
    await writeFile(file, "not a directory");
    await checkCodexPermissions(cwd, "-c model_reasoning_effort=high -c web_search=live");
    expect(await readdir(cwd)).toEqual([".agents"]);
    for (const path of [file, join(cwd, "missing")]) {
      await expect(checkCodexPermissions(path, "")).rejects.toBeInstanceOf(AutomationBlocked);
    }
  });
});
