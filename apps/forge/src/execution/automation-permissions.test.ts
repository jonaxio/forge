import { execFileSync } from "node:child_process";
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
    await expect(checkCodexPermissions(tmpdir(), "workspace-write", [], args)).rejects.toThrow(/conflicting/);
  });

  it("checks real host access without creating files or modifying the Git index", async ({ onTestFinished }) => {
    const cwd = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const check = () => checkCodexPermissions(cwd, "danger-full-access", ["git-write", "agents-write"],
      "-c model_reasoning_effort=high -c web_search=live");
    await expect(check()).rejects.toThrow(/git-write/);
    execFileSync("git", ["init", "-q"], { cwd });
    await check();
    expect(await readdir(cwd)).toEqual([".git"]);
    expect(await readdir(join(cwd, ".git"))).not.toContain("index");
    await writeFile(join(cwd, ".agents"), "not a directory");
    await expect(check()).rejects.toThrow(/agents-write/);
    await expect(checkCodexPermissions(join(cwd, "missing"), "workspace-write", [], ""))
      .rejects.toBeInstanceOf(AutomationBlocked);
  });
});
