import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireWorktreeLock,
  cleanupOrphanWorktrees,
  createTaskWorkspace,
  mergeChildWorkspace,
  reclaimOrphanedWorktreeLock,
  removeWorkspace,
  resolveWorktreesRoot,
  taskPatch,
  workspaceTree
} from "./task-workspace.js";
import { initCollabDir, linkCollabDir } from "./collab-dir.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(cwd: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  return git;
}

afterEach(async () => {
  delete process.env.FORGE_WORKTREES_DIR;
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("task-workspace optimizations", () => {
  it("isolates worktrees under FORGE_WORKTREES_DIR and cleans orphaned worktrees whose parent repo is gone", async () => {
    const customRoot = await makeTempDir("forge-wt-root-");
    process.env.FORGE_WORKTREES_DIR = customRoot;
    expect(resolveWorktreesRoot()).toBe(customRoot);

    const repo = await makeTempDir("forge-wt-repo-");
    const git = initGitRepo(repo);
    await writeFile(join(repo, "a.txt"), "hello\n");
    git("add", ".");
    git("commit", "-m", "init");

    const ws = await createTaskWorkspace(repo);
    expect(ws.path.startsWith(join(customRoot, "task-"))).toBe(true);

    // Active repo worktree must NOT be removed.
    expect((await cleanupOrphanWorktrees(customRoot)).removed).toBe(0);
    expect(await stat(ws.path).then(() => true).catch(() => false)).toBe(true);

    // Remove the parent repo so the worktree becomes an orphan.
    await rm(repo, { recursive: true, force: true });
    expect((await cleanupOrphanWorktrees(customRoot)).removed).toBe(1);
    expect(await stat(ws.path).then(() => true).catch(() => false)).toBe(false);
  });

  it("computes workspaceTree accurately via fast porcelain staging for clean, modified, same-size, deleted, and untracked files", async () => {
    const repo = await makeTempDir("forge-fast-tree-");
    const git = initGitRepo(repo);
    await writeFile(join(repo, "keep.txt"), "abcd\n");
    await writeFile(join(repo, "remove.txt"), "bye\n");
    git("add", ".");
    git("commit", "-m", "init");

    const cleanTree = await workspaceTree(repo);
    expect(cleanTree).toBe(git("rev-parse", "HEAD^{tree}"));

    // Same-size edit on keep.txt must produce a distinct tree hash.
    await writeFile(join(repo, "keep.txt"), "wxyz\n");
    const editedTree = await workspaceTree(repo);
    expect(editedTree).not.toBe(cleanTree);

    // Delete + untracked subdirectory.
    await rm(join(repo, "remove.txt"));
    await mkdir(join(repo, "nested"), { recursive: true });
    await writeFile(join(repo, "nested/new.txt"), "added\n");
    const dirtyTree = await workspaceTree(repo);
    expect(dirtyTree).not.toBe(editedTree);
    const diff = git("diff", "--name-status", cleanTree, dirtyTree);
    expect(diff).toContain("M\tkeep.txt");
    expect(diff).toContain("D\tremove.txt");
    expect(diff).toContain("A\tnested/new.txt");
  });

  it("reclaims orphaned process locks on managed worktrees before retry", async () => {
    const customRoot = await makeTempDir("forge-lock-root-");
    process.env.FORGE_WORKTREES_DIR = customRoot;
    const repo = await makeTempDir("forge-lock-repo-");
    const git = initGitRepo(repo);
    await writeFile(join(repo, "a.txt"), "1\n");
    git("add", ".");
    git("commit", "-m", "init");

    const ws = await createTaskWorkspace(repo);
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: process.platform !== "win32",
      stdio: "ignore"
    });
    expect(sleeper.pid).toBeTruthy();

    await acquireWorktreeLock(ws.path, sleeper.pid!, {
      pgid: process.platform !== "win32" ? sleeper.pid : undefined,
      label: "test-orphan"
    });
    const reclaimed = await reclaimOrphanedWorktreeLock(ws.path);
    expect(reclaimed.terminatedPid).toBe(sleeper.pid);

    await removeWorkspace(ws);
  });

  it("excludes .forge/collab files and symlinks from workspaceTree and taskPatch while keeping other .forge files", async () => {
    const repo = await makeTempDir("forge-collab-exclude-");
    const git = initGitRepo(repo);
    await writeFile(join(repo, "app.ts"), "export const v = 1;\n");
    git("add", ".");
    git("commit", "-m", "init");

    const cleanTree = await workspaceTree(repo);
    const sharedDir = await initCollabDir(repo, {
      title: "Parallel collab",
      participants: [{ id: "w1", label: "Worker 1" }]
    });
    await writeFile(join(sharedDir, "contracts.md"), "export interface Shared { id: string }\n");

    expect(await workspaceTree(repo)).toBe(cleanTree);

    // Other files under .forge/ should still be tracked normally.
    await writeFile(join(repo, ".forge", "keep.txt"), "keep-me\n");
    const withKeepTree = await workspaceTree(repo);
    expect(withKeepTree).not.toBe(cleanTree);
    const diffNames = git("diff", "--name-only", cleanTree, withKeepTree);
    expect(diffNames).toBe(".forge/keep.txt");

    // Child worktree with symlinked .forge/collab should also stay clean in diff/patch.
    const child = await createTaskWorkspace(repo);
    try {
      await linkCollabDir(sharedDir, child.path);
      expect(await workspaceTree(child.path)).toBe(cleanTree);
      const patch = await taskPatch(child, "diff");
      expect(patch.diff).toBe("");
    } finally {
      await removeWorkspace(child);
    }
  });

  it("3-way merges non-conflicting child worktrees and reports conflicts without corrupting parent", async () => {
    const repo = await makeTempDir("forge-child-merge-repo-");
    const git = initGitRepo(repo);
    await writeFile(join(repo, "shared.txt"), "line1\nline2\nline3\nline4\nline5\n");
    git("add", ".");
    git("commit", "-m", "init");

    const parent = await createTaskWorkspace(repo, "snapshot", "req-");
    const childA = await createTaskWorkspace(parent.path, "snapshot", "task-");
    const childB = await createTaskWorkspace(parent.path, "snapshot", "task-");
    const childConflict = await createTaskWorkspace(parent.path, "snapshot", "task-");

    try {
      await writeFile(join(childA.path, "a.ts"), "export const a = 1;\n");
      await writeFile(join(childB.path, "b.ts"), "export const b = 2;\n");

      const mergedA = await mergeChildWorkspace(childA, parent.path);
      expect(mergedA.changed).toBe(true);
      expect(mergedA.conflicts).toEqual([]);

      const mergedB = await mergeChildWorkspace(childB, parent.path);
      expect(mergedB.changed).toBe(true);
      expect(mergedB.conflicts).toEqual([]);

      // Conflicting change on a.ts against already-merged childA
      await writeFile(join(childConflict.path, "a.ts"), "export const a = 999;\n");
      const beforeConflictTree = await workspaceTree(parent.path);
      const conflicted = await mergeChildWorkspace(childConflict, parent.path);
      expect(conflicted.changed).toBe(false);
      expect(conflicted.conflicts).toEqual(["a.ts"]);
      expect(await workspaceTree(parent.path)).toBe(beforeConflictTree);
    } finally {
      await removeWorkspace(childA);
      await removeWorkspace(childB);
      await removeWorkspace(childConflict);
      await removeWorkspace(parent);
    }
  });
});
