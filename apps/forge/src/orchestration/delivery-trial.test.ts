import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runTrial, trialConfig } from "./delivery-trial.js";

it("replays a pinned task with bounded repairs without changing the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    await writeFile(join(root, "value"), "before");
    git("add", "value");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
    const input = { ...trialConfig.parse({ task: "tsk_test", verify: ["grep -q after value"] }),
      root, base: git("rev-parse", "HEAD"), goal: "edit", agent: { preset: "codex" as const, model: "mock" } };
    const fake = { exitCode: 0, stdout: "", stderr: "", command: "", args: [], sessionId: null, trace: [], durationMs: 1 };
    const trial = await runTrial(input, async ({ cwd, prompt, codexSandbox, permissionMode }) => {
      expect(codexSandbox).toBe("workspace-write");
      expect(permissionMode).toBe("auto-approve");
      if (prompt.includes("grep")) await writeFile(join(cwd!, "value"), "after");
      return fake;
    });
    expect(trial).toMatchObject({ attempts: 2, verified: true, tokens: null, costUsd: null });
    expect(await runTrial({ ...input, retries: 0 }, async () => fake)).toMatchObject({ attempts: 1, verified: false });
    expect(await readFile(join(root, "value"), "utf8")).toBe("before");
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
