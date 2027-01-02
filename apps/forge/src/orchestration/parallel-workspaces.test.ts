import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { initCollabDir } from "../workspace/collab-dir.js";
import {
  cleanupSavedParallelRefs,
  createParallelWorkspaces,
  mergeSavedParallelWorkspaces,
  validateParallelScopes
} from "./parallel-workspaces.js";

const workers = [{ nodeId: "ui", paths: ["web/"] }, { nodeId: "api", paths: ["server.ts"] }];

describe("parallel workspaces", () => {
  it.each(["", ".", "..", "../src", "/web", "C:/web", ".git/config", "src/*", "WEB/a.ts", "web"])(
    "rejects ambiguous or overlapping scope %s", path => {
      expect(() => validateParallelScopes([workers[0]!, { nodeId: "other", paths: [path] }])).toThrow();
    }
  );

  it("shares the dirty snapshot, rejects partial merges and leaves the source repository intact", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "forge-worker-test-")));
    vi.stubEnv("HOME", home);
    const root = join(home, "repo");
    const task = join(home, "task");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    try {
      await mkdir(root);
      git("init", "-q");
      await writeFile(join(root, "server.ts"), "original");
      git("add", "server.ts");
      const base = git("-c", "user.name=Test", "-c", "user.email=test@example.org",
        "commit-tree", git("write-tree"), "-m", "base");
      git("update-ref", "HEAD", base);
      git("worktree", "add", "-q", "--detach", task, base);
      await mkdir(join(task, "web"));
      await writeFile(join(task, "web/page.ts"), "untracked");
      await writeFile(join(task, "server.ts"), "dirty");
      const before = git("worktree", "list", "--porcelain");
      const group = await createParallelWorkspaces(task, workers);
      try {
        const ui = group.pathFor("ui");
        const api = group.pathFor("api");
        expect(ui).not.toBe(api);
        expect(await readFile(join(ui, "server.ts"), "utf8")).toBe("dirty");
        expect(await readFile(join(api, "web/page.ts"), "utf8")).toBe("untracked");
        await writeFile(join(ui, "web/page.ts"), "edited");
        await writeFile(join(ui, "web/binary"), Buffer.from([0, 255]));
        await writeFile(join(api, "server.ts"), "changed");
        await rename(join(api, "web/page.ts"), join(api, "bad"));
        await expect(group.merge()).rejects.toThrow("outside");
        expect(await readFile(join(task, "web/page.ts"), "utf8")).toBe("untracked");
        await rename(join(api, "bad"), join(api, "web/page.ts"));
        await writeFile(join(task, "server.ts"), "intervening edit");
        await expect(group.merge()).rejects.toThrow("workspace changed");
        expect(await readFile(join(task, "server.ts"), "utf8")).toBe("intervening edit");
        await writeFile(join(task, "server.ts"), "dirty");
        await expect(group.merge(AbortSignal.abort())).rejects.toThrow();
        await group.merge();
        expect(await readFile(join(task, "server.ts"), "utf8")).toBe("changed");
        expect(await readFile(join(task, "web/page.ts"), "utf8")).toBe("edited");
        expect(await readFile(join(task, "web/binary"))).toEqual(Buffer.from([0, 255]));
        expect(git("-C", task, "diff", "--cached")).toBe("");
        expect(git("status", "--porcelain")).toBe("");
      } finally {
        await group.cleanup();
      }
      expect(git("worktree", "list", "--porcelain")).toBe(before);
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it("shares .forge/collab across workers, persists snapshots across cleanup, and supports single-worker reset", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "forge-worker-collab-")));
    vi.stubEnv("HOME", home);
    const root = join(home, "repo");
    const task = join(home, "task");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    try {
      await mkdir(root);
      git("init", "-q");
      await writeFile(join(root, "server.ts"), "original\n");
      git("add", "server.ts");
      const base = git("-c", "user.name=Test", "-c", "user.email=test@example.org",
        "commit-tree", git("write-tree"), "-m", "base");
      git("update-ref", "HEAD", base);
      git("worktree", "add", "-q", "--detach", task, base);

      const sharedCollabDir = await initCollabDir(task, {
        title: "Collab test",
        participants: workers.map(w => ({ id: w.nodeId, label: w.nodeId, scope: w.paths }))
      });
      const runId = "run-collab-1";
      const group = await createParallelWorkspaces(task, workers, { runId, sharedCollabDir });
      try {
        const ui = group.pathFor("ui");
        const api = group.pathFor("api");
        await writeFile(join(api, ".forge/collab/contracts.md"), "export type Payload = { ok: true };\n");
        expect(await readFile(join(ui, ".forge/collab/contracts.md"), "utf8")).toContain("Payload");

        await mkdir(join(ui, "web"), { recursive: true });
        await writeFile(join(ui, "web/page.ts"), "bad-attempt\n");
        await group.resetWorker("ui");
        // Collab link remains intact after resetWorker while dirty edits are reverted.
        expect(await readFile(join(ui, ".forge/collab/contracts.md"), "utf8")).toContain("Payload");
        await mkdir(join(ui, "web"), { recursive: true });
        await writeFile(join(ui, "web/page.ts"), "good-ui\n");
        await writeFile(join(api, "server.ts"), "good-api\n");

        await group.captureWorker("ui");
        await group.captureWorker("api");
      } finally {
        await group.cleanup();
      }

      // Merge still succeeds from saved Git refs even after temporary worker worktrees were removed.
      const outcome = await mergeSavedParallelWorkspaces(task, runId, workers);
      expect(outcome.clean).toBe(true);
      expect(outcome.appliedWorkers).toEqual(["ui", "api"]);
      expect(await readFile(join(task, "web/page.ts"), "utf8")).toBe("good-ui\n");
      expect(await readFile(join(task, "server.ts"), "utf8")).toBe("good-api\n");
      await cleanupSavedParallelRefs(task, runId, ["ui", "api"]);
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);
});
