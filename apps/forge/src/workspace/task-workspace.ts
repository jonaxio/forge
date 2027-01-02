import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Task, TaskExecution } from "@forge/db";
import { diagnostic } from "../shared/diagnostics.js";
import { isCollabPath } from "./collab-dir.js";

type Workspace = NonNullable<TaskExecution["workspace"]>;
const exec = promisify(execFile);

async function git(cwd: string, args: string[], index?: string) {
  const start = performance.now();
  let command = args[0] === "--literal-pathspecs" ? 1 : 0;
  while (args[command] === "-c") command += 2;
  const operation = args[command];
  try {
    const { stdout } = await exec("git", args, {
      cwd, timeout: 60000, maxBuffer: 32 * 1024 * 1024,
      env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env
    });
    const durationMs = Math.round(performance.now() - start);
    if (durationMs >= 500) diagnostic("git.slow", { operation, durationMs });
    return stdout;
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "number" ? error.code : undefined;
    diagnostic("git.failed", { operation, code, durationMs: Math.round(performance.now() - start) });
    throw error;
  }
}

export async function checkedDirectory(path?: string | null) {
  const trimmed = path?.trim();
  const expanded =
    trimmed === "~"
      ? homedir()
      : trimmed && (trimmed.startsWith("~/") || trimmed.startsWith("~\\"))
        ? join(homedir(), trimmed.slice(2))
        : trimmed;
  if (!expanded || !isAbsolute(expanded) || !(await stat(expanded).catch(() => null))?.isDirectory()) {
    throw new Error("Configure an existing absolute project workspace directory before running.");
  }
  return realpath(expanded);
}

export async function gitTreeIfAvailable(path: string) {
  try {
    await git(path, ["rev-parse", "--verify", "HEAD"]);
  } catch { return undefined; }
  return workspaceTree(path);
}

async function singleFile(path: string, name: string) {
  const entries = await readdir(path);
  if (entries.length !== 1 || entries[0] !== name) return;
  const file = join(path, name);
  const info = await lstat(file);
  if (!info.isFile() || info.size > 200_000) return;
  return { text: await readFile(file, "utf8"), mode: info.mode };
}

function onlyRequestedNumber(before: string, after: string, goal: string) {
  if (before === after || /[\0\uFFFD]/.test(before + after)) return false;
  const values = after.match(/\d+/g) ?? [];
  const old = before.match(/\d+/g) ?? [];
  const changed = values.filter((value, i) => value !== old[i]);
  return changed.length === 1 && old.length === values.length &&
    before.replace(/\d+/g, "\0") === after.replace(/\d+/g, "\0") &&
    goal.match(/\d+/g)?.at(-1) === changed[0];
}

export async function adjustmentEvidence(path: string, name: string, goal: string) {
  const tree = await gitTreeIfAvailable(path);
  const file = tree ? undefined : await singleFile(path, name);
  return async (current?: string) => {
    if (tree && current) {
      const { files, diff, truncated } = await acceptanceChanges(path, tree, current);
      if (truncated || files.length !== 1 || files[0] !== name || /^(old mode|new mode|Binary files)/m.test(diff)) return false;
      const lines = diff.split("\n");
      const old = lines.filter(line => /^-(?!-- )/.test(line));
      const next = lines.filter(line => /^\+(?!\+\+ )/.test(line));
      return old.length === 1 && next.length === 1 && onlyRequestedNumber(old[0]!.slice(1), next[0]!.slice(1), goal);
    }
    if (!file || current) return false;
    const next = await singleFile(path, name);
    return Boolean(next && file.mode === next.mode && onlyRequestedNumber(file.text, next.text, goal));
  };
}

async function resolveGitIndexPath(repoPath: string): Promise<string | null> {
  const dotGit = join(repoPath, ".git");
  const info = await lstat(dotGit).catch(() => null);
  if (!info) return null;
  if (info.isDirectory()) return join(dotGit, "index");
  if (!info.isFile()) return null;
  const content = await readFile(dotGit, "utf8").catch(() => "");
  const match = /^gitdir:\s*(.+)$/m.exec(content);
  if (!match?.[1]) return null;
  const gitDir = resolve(repoPath, match[1].trim());
  return join(gitDir, "index");
}

const FAST_STAGE_MAX_PATHS = 500;
const FAST_STAGE_CHUNK_SIZE = 100;

function parsePorcelainStatus(raw: string): { paths: string[]; needsFullStage: boolean } {
  if (!raw) return { paths: [], needsFullStage: false };
  const tokens = raw.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    if (entry.length < 4) return { paths: [], needsFullStage: true };
    const x = entry[0]!;
    const y = entry[1]!;
    const filePath = entry.slice(3);
    if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
      return { paths: [], needsFullStage: true };
    }
    if (filePath === ".gitignore" || filePath.endsWith("/.gitignore") || filePath === ".forge" || filePath === ".forge/") {
      return { paths: [], needsFullStage: true };
    }
    if (isCollabPath(filePath)) {
      if (x === "R" || x === "C" || y === "R" || y === "C") {
        i += 1;
      }
      continue;
    }
    paths.push(filePath);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const origPath = tokens[i + 1];
      if (origPath && !isCollabPath(origPath)) {
        paths.push(origPath);
        i += 1;
      } else if (origPath) {
        i += 1;
      }
    }
    if (paths.length > FAST_STAGE_MAX_PATHS) {
      return { paths: [], needsFullStage: true };
    }
  }
  return { paths: [...new Set(paths)], needsFullStage: false };
}

async function stageWorkingTree(repoPath: string, index: string, populateIndex = true): Promise<string> {
  const sourceIndex = await resolveGitIndexPath(repoPath);
  if (sourceIndex) {
    try {
      const statusRaw = await git(repoPath, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
      if (!statusRaw) {
        if (!populateIndex) {
          return (await git(repoPath, ["rev-parse", "HEAD^{tree}"])).trim();
        }
        const { mtime } = await stat(sourceIndex);
        await copyFile(sourceIndex, index);
        await utimes(index, mtime, mtime);
        return (await git(repoPath, ["write-tree"], index)).trim();
      }
      const { mtime } = await stat(sourceIndex);
      await copyFile(sourceIndex, index);
      // A newer index timestamp can hide same-size edits from Git's racy-clean check.
      await utimes(index, mtime, mtime);
      const parsed = parsePorcelainStatus(statusRaw);
      if (!parsed.needsFullStage && parsed.paths.length === 0) {
        if (!populateIndex) {
          return (await git(repoPath, ["rev-parse", "HEAD^{tree}"])).trim();
        }
        return (await git(repoPath, ["write-tree"], index)).trim();
      }
      if (!parsed.needsFullStage && parsed.paths.length > 0) {
        for (let offset = 0; offset < parsed.paths.length; offset += FAST_STAGE_CHUNK_SIZE) {
          const chunk = parsed.paths.slice(offset, offset + FAST_STAGE_CHUNK_SIZE);
          await git(repoPath, ["--literal-pathspecs", "add", "-A", "--", ...chunk], index);
        }
      } else {
        await git(repoPath, ["add", "-A", "--", ".", ":(exclude).forge/collab"], index);
      }
      return (await git(repoPath, ["write-tree"], index)).trim();
    } catch {
      // Fallback when source index is missing, locked, or contains unmerged entries.
      await rm(index, { force: true }).catch(() => undefined);
    }
  }
  await git(repoPath, ["read-tree", "HEAD"], index);
  await git(repoPath, ["add", "-A", "--", ".", ":(exclude).forge/collab"], index);
  return (await git(repoPath, ["write-tree"], index)).trim();
}

export async function workspaceTree(path: string) {
  const temp = await mkdtemp(join(tmpdir(), "forge-tree-"));
  try {
    const index = join(temp, "index");
    return await stageWorkingTree(path, index, false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function canRecheckTask(task: Task, path: string, current: string) {
  const execution = task.execution;
  if (execution?.strategy !== "quick" || execution.previewSelector || execution.previewUrl ||
      task.collaborationMode === "development") return false;
  const scope = execution.smartReview;
  if (!scope) return task.collaborationMode !== "smart";
  if (execution.workspace || !execution.verifiedTree || !scope.commands.length ||
      scope.commands.length !== task.verifyCommands?.length ||
      scope.commands.some((command, index) => command !== task.verifyCommands?.[index])) return false;
  // Rechecks advance verifiedTree, but must never expand the original review's scope.
  const reviewed = scope.reviewed ?? execution.verifiedTree;
  const files = async (from: string, to: string) =>
    (await git(path, ["diff", "--no-renames", "--name-only", "-z", from, to])).split("\0").slice(0, -1);
  try {
    const delivered = new Set(await files(scope.base, reviewed));
    return delivered.size > 0 && (await files(reviewed, current)).every(file => !delivered.has(file));
  } catch {
    return false;
  }
}

export async function acceptanceChanges(path: string, verified: string, current: string, base?: string) {
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];
  const raw = (from: string, to: string) => git(path, [...args, "--raw", "-z", from, to]);
  const records = (await raw(verified, current)).split("\0").slice(0, -1);
  const files = records.filter((_, index) => index % 2 === 1);
  const diff = await git(path, [...args, verified, current]);
  const truncated = Buffer.byteLength(diff) > 200_000;
  // Check the original deliverable too, so a later README edit cannot bypass code verification.
  const docsOnly = (entries: string[]) => entries.every((entry, index) => index % 2 === 0
    ? /^:(?:100644|000000) (?:100644|000000) /.test(entry)
    : /^(?:docs\/.+|[^/]+)\.(?:md|txt)$/i.test(entry));
  const manual = Boolean(base && files.length && !truncated && !diff.includes("\uFFFD") && !/^Binary files /m.test(diff)
    && docsOnly(records) && docsOnly((await raw(base, verified)).split("\0").slice(0, -1)));
  return { files, diff: Buffer.from(diff).subarray(0, 200_000).toString(), truncated, manual };
}

async function snapshotCommit(path: string, tree: string) {
  return (await git(path, ["-c", "user.name=Forge", "-c", "user.email=forge@localhost",
    "commit-tree", tree, "-p", "HEAD", "-m", "Forge task snapshot"])).trim();
}

export async function checkpoint(ws: Workspace, label: string, tree?: string) {
  const commit = await snapshotCommit(ws.path, tree ?? await workspaceTree(ws.path));
  await git(ws.path, ["update-ref", "refs/worktree/forge/" + commit, commit]);
  return { commit, createdAt: new Date().toISOString(), label };
}

export async function restoreCheckpoint(ws: Workspace, target: string, current: string) {
  const temp = await mkdtemp(join(tmpdir(), "forge-restore-"));
  try {
    const file = join(temp, "restore.patch");
    await git(ws.path, ["diff", "--binary", "--no-ext-diff", "--no-textconv", "--output=" + file, current, target]);
    if (!(await stat(file)).size) return;
    await git(ws.path, ["apply", "--whitespace=nowarn", "--check", file]);
    await git(ws.path, ["apply", "--whitespace=nowarn", file]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function resolveWorktreesRoot(): string {
  const configured = process.env.FORGE_WORKTREES_DIR?.trim();
  if (configured) {
    return resolve(configured);
  }
  if (process.env.VITEST) {
    return join(tmpdir(), `forge-test-${process.pid}`, ".forge", "worktrees");
  }
  return join(homedir(), ".forge", "worktrees");
}

export function isManagedWorktreePath(pathValue: string | null | undefined): boolean {
  if (!pathValue) return false;
  const root = resolveWorktreesRoot();
  return pathValue.startsWith(join(root, "task-")) || pathValue.startsWith(join(root, "req-"));
}

type WorktreeLockRecord = {
  pid: number;
  pgid?: number;
  label?: string;
  acquiredAt: string;
};

function worktreeLockPath(worktreePath: string): string {
  return join(resolveWorktreesRoot(), ".locks", `${basename(worktreePath)}.json`);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export async function acquireWorktreeLock(
  worktreePath: string,
  pid: number,
  options?: { pgid?: number; label?: string }
): Promise<void> {
  if (!isManagedWorktreePath(worktreePath)) return;
  const lockFile = worktreeLockPath(worktreePath);
  await mkdir(join(resolveWorktreesRoot(), ".locks"), { recursive: true, mode: 0o700 });
  const payload: WorktreeLockRecord = {
    pid,
    ...(options?.pgid ? { pgid: options.pgid } : {}),
    ...(options?.label ? { label: options.label } : {}),
    acquiredAt: new Date().toISOString()
  };
  await writeFile(lockFile, JSON.stringify(payload), { mode: 0o600 }).catch(() => undefined);
}

export async function releaseWorktreeLock(worktreePath: string, expectedPid?: number): Promise<void> {
  if (!isManagedWorktreePath(worktreePath)) return;
  const lockFile = worktreeLockPath(worktreePath);
  if (expectedPid !== undefined) {
    const raw = await readFile(lockFile, "utf8").catch(() => null);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<WorktreeLockRecord>;
        if (parsed.pid !== undefined && parsed.pid !== expectedPid) return;
      } catch {
        // Ignore corrupted lockfile and remove it.
      }
    }
  }
  await rm(lockFile, { force: true }).catch(() => undefined);
}

export async function reclaimOrphanedWorktreeLock(worktreePath: string): Promise<{ terminatedPid: number | null }> {
  if (!isManagedWorktreePath(worktreePath)) return { terminatedPid: null };
  const lockFile = worktreeLockPath(worktreePath);
  const raw = await readFile(lockFile, "utf8").catch(() => null);
  if (!raw) return { terminatedPid: null };
  let record: Partial<WorktreeLockRecord> | null = null;
  try {
    record = JSON.parse(raw) as Partial<WorktreeLockRecord>;
  } catch {
    await rm(lockFile, { force: true }).catch(() => undefined);
    return { terminatedPid: null };
  }
  const pid = record?.pid;
  if (!pid || pid === process.pid || !isPidAlive(pid)) {
    await rm(lockFile, { force: true }).catch(() => undefined);
    return { terminatedPid: null };
  }
  const target = process.platform !== "win32" && record?.pgid ? -record.pgid : pid;
  try {
    process.kill(target, "SIGTERM");
  } catch {
    try { process.kill(pid, "SIGTERM"); } catch { /* Already exited. */ }
  }
  const deadline = Date.now() + 800;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await new Promise(resolveTimer => setTimeout(resolveTimer, 50));
  }
  if (isPidAlive(pid)) {
    try {
      process.kill(target, "SIGKILL");
    } catch {
      try { process.kill(pid, "SIGKILL"); } catch { /* Already exited. */ }
    }
  }
  await rm(lockFile, { force: true }).catch(() => undefined);
  diagnostic("worktree.lock.reclaimed", { pid, worktree: basename(worktreePath) });
  return { terminatedPid: pid };
}

export async function cleanupOrphanWorktrees(root = resolveWorktreesRoot()): Promise<{ removed: number }> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith("task-") && !entry.name.startsWith("req-")) continue;
    const entryPath = join(root, entry.name);
    const dotGit = join(entryPath, ".git");
    const info = await lstat(dotGit).catch(() => null);
    if (!info?.isFile()) continue;
    const content = await readFile(dotGit, "utf8").catch(() => "");
    const match = /^gitdir:\s*(.+)$/m.exec(content);
    if (!match?.[1]) continue;
    const gitDir = resolve(entryPath, match[1].trim());
    const targetExists = await stat(gitDir).then(() => true).catch(() => false);
    if (!targetExists) {
      await rm(entryPath, { recursive: true, force: true }).catch(() => undefined);
      await rm(join(root, ".locks", `${entry.name}.json`), { force: true }).catch(() => undefined);
      removed += 1;
    }
  }
  if (removed > 0) {
    diagnostic("worktrees.orphans.cleaned", { removed });
  }
  return { removed };
}

export async function createTaskWorkspace(root: string, source?: "snapshot" | string, prefix: "task-" | "req-" = "task-") {
  if ((await git(root, ["rev-parse", "--show-prefix"])).trim()) {
    throw new Error("Select the repository root for isolated execution.");
  }
  const base = source === "snapshot" ? await snapshotCommit(root, await workspaceTree(root))
    : source ?? (await git(root, ["rev-parse", "--verify", "HEAD"])).trim();
  const worktreesRoot = resolveWorktreesRoot();
  await mkdir(worktreesRoot, { recursive: true, mode: 0o700 });
  const path = await mkdtemp(join(worktreesRoot, prefix));
  try {
    await git(root, ["worktree", "add", "--detach", path, base]);
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
  diagnostic("worktree.created", { base: base.slice(0, 12), prefix, snapshot: source === "snapshot" });
  return { root, path, base };
}

export async function removeWorkspace(ws: Pick<Workspace, "root" | "path">) {
  if (!isManagedWorktreePath(ws.path)) {
    return;
  }
  await reclaimOrphanedWorktreeLock(ws.path).catch(() => undefined);
  await git(ws.root, ["worktree", "remove", "--force", ws.path]).catch(async () => {
    await rm(ws.path, { recursive: true, force: true });
    await git(ws.root, ["worktree", "prune"]).catch(() => undefined);
  });
  await releaseWorktreeLock(ws.path).catch(() => undefined);
  diagnostic("worktree.discarded");
}

export async function checkWorkspace(ws: Workspace, directory?: string | null) {
  if (!isManagedWorktreePath(ws.path)) {
    throw new Error("Task workspace no longer matches this project.");
  }
  const [resolvedDir, resolvedWsPath, toplevel, rootCommonDir, wsCommonDir] = await Promise.all([
    checkedDirectory(directory),
    realpath(ws.path),
    git(ws.path, ["rev-parse", "--show-toplevel"]).then((value) => realpath(value.trim())),
    git(ws.root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    git(ws.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  ]);
  if (ws.root !== resolvedDir || resolvedWsPath !== toplevel || rootCommonDir.trim() !== wsCommonDir.trim()) {
    throw new Error("Task workspace no longer matches this project.");
  }
}

export async function rebaseWorkspace(ws: Workspace) {
  const currentTree = await workspaceTree(ws.path);
  const baseTree = (await git(ws.path, ["rev-parse", `${ws.base}^{tree}`])).trim();
  const headCommit = (await git(ws.root, ["rev-parse", "--verify", "HEAD"])).trim();
  const headTree = (await git(ws.root, ["rev-parse", `${headCommit}^{tree}`])).trim();
  const rootTree = await workspaceTree(ws.root);
  const nextBase = rootTree === headTree ? headCommit : await snapshotCommit(ws.root, rootTree);

  if (rootTree === baseTree) {
    if (nextBase !== ws.base) {
      await git(ws.path, ["update-ref", "--no-deref", "HEAD", nextBase]);
      await git(ws.path, ["read-tree", nextBase]);
      await git(ws.path, ["update-ref", "refs/worktree/forge/" + nextBase, nextBase]);
    }
    return {
      workspace: { ...ws, base: nextBase, applied: false },
      preRebaseTree: currentTree,
      tree: currentTree,
      conflicts: [] as string[],
      backup: undefined,
      changedBase: false
    };
  }

  const backup = await checkpoint(ws, "Before rebase", currentTree);
  let mergedTree = rootTree;
  let conflicts: string[] = [];

  if (currentTree !== baseTree) {
    try {
      const result = await git(ws.root, [
        "-c", "merge.renames=false", "merge-tree", "--write-tree",
        "--name-only", "--no-messages", "-z", "--merge-base=" + ws.base, nextBase, backup.commit
      ]);
      mergedTree = result.split("\0")[0]!.trim();
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== 1 ||
          !("stdout" in error) || typeof error.stdout !== "string") {
        throw error;
      }
      const parts = error.stdout.split("\0").filter(Boolean);
      const treeCandidate = parts[0]?.trim() ?? "";
      if (!/^[0-9a-f]{40,64}$/i.test(treeCandidate) || parts.length < 2) {
        throw error;
      }
      mergedTree = treeCandidate;
      conflicts = [...new Set(parts.slice(1))];
    }
  }

  await restoreCheckpoint(ws, mergedTree, currentTree);
  await git(ws.path, ["update-ref", "--no-deref", "HEAD", nextBase]);
  await git(ws.path, ["read-tree", nextBase]);
  await git(ws.path, ["update-ref", "refs/worktree/forge/" + nextBase, nextBase]);

  const materializedTree = await workspaceTree(ws.path);
  if (materializedTree !== mergedTree) {
    await restoreCheckpoint(ws, currentTree, materializedTree).catch(() => undefined);
    await git(ws.path, ["update-ref", "--no-deref", "HEAD", ws.base]).catch(() => undefined);
    await git(ws.path, ["read-tree", ws.base]).catch(() => undefined);
    throw new Error("Failed to materialize rebased worktree cleanly.");
  }

  diagnostic("git.rebase", {
    base: nextBase.slice(0, 12),
    conflicts: conflicts.length,
    tree: mergedTree.slice(0, 12)
  });

  return {
    workspace: { ...ws, base: nextBase, applied: false },
    preRebaseTree: currentTree,
    tree: mergedTree,
    conflicts,
    backup,
    changedBase: true
  };
}

export async function mergeChildWorkspace(
  childWs: Pick<Workspace, "base" | "path" | "root">,
  parentPath: string
): Promise<{ changed: boolean; conflicts: string[]; tree: string }> {
  const [childTree, baseTree, parentTree] = await Promise.all([
    workspaceTree(childWs.path),
    git(childWs.path, ["rev-parse", `${childWs.base}^{tree}`]).then((value) => value.trim()),
    workspaceTree(parentPath)
  ]);

  if (childTree === baseTree) {
    return { changed: false, conflicts: [], tree: parentTree };
  }

  let targetTree = childTree;
  if (parentTree !== baseTree) {
    const [parentCommit, childCommit] = await Promise.all([
      snapshotCommit(parentPath, parentTree),
      snapshotCommit(childWs.path, childTree)
    ]);
    try {
      const result = await git(parentPath, [
        "-c", "merge.renames=false", "merge-tree", "--write-tree",
        "--name-only", "--no-messages", "-z", "--merge-base=" + childWs.base, parentCommit, childCommit
      ]);
      targetTree = result.split("\0")[0]!.trim();
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === 1 &&
        "stdout" in error &&
        typeof error.stdout === "string"
      ) {
        const files = [...new Set(error.stdout.split("\0").slice(1).filter(Boolean))];
        if (files.length > 0) {
          diagnostic("git.child_merge.conflict", { count: files.length });
          return { changed: false, conflicts: files, tree: parentTree };
        }
      }
      throw error;
    }
  }

  if (targetTree === parentTree) {
    return { changed: false, conflicts: [], tree: parentTree };
  }

  const temp = await mkdtemp(join(tmpdir(), "forge-child-merge-"));
  try {
    const patchFile = join(temp, "child.patch");
    await git(parentPath, [
      "diff", "--binary", "--no-ext-diff", "--no-textconv",
      "--output=" + patchFile, parentTree, targetTree
    ]);
    const bytes = (await stat(patchFile)).size;
    if (bytes > 0) {
      await git(parentPath, ["apply", "--whitespace=nowarn", "--check", patchFile]);
      await git(parentPath, ["apply", "--whitespace=nowarn", patchFile]);
    }
    diagnostic("git.child_merge.applied", { bytes, tree: targetTree.slice(0, 12) });
    return { changed: bytes > 0, conflicts: [], tree: targetTree };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function mergeTaskTree(ws: Workspace, target: string, tree: string) {
  const [targetCommit, treeCommit] = await Promise.all([
    snapshotCommit(ws.root, target),
    snapshotCommit(ws.root, tree)
  ]);
  try {
    const result = await git(ws.root, ["-c", "merge.renames=false", "merge-tree", "--write-tree",
      "--name-only", "--no-messages", "-z", "--merge-base=" + ws.base, targetCommit, treeCommit]);
    return result.split("\0")[0]!;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== 1 ||
        !("stdout" in error) || typeof error.stdout !== "string") throw error;
    const files = error.stdout.split("\0").slice(1).filter(Boolean);
    if (!files.length) throw error;
    diagnostic("git.merge.conflict", { count: files.length, localFiles: files.slice(0, 20).map(name => name.slice(0, 300)) });
    const names = files.slice(0, 5).map(name => JSON.stringify(name)).join(", ");
    throw new Error(`Conflicting local changes: ${names}${files.length > 5 ? " …" : ""}`);
  }
}

// Use a disposable index to include new files and agent commits without staging user files.
export async function taskPatch(ws: Workspace, action: "diff" | "apply" | "discard", revision?: string, verifiedTree?: string) {
  const temp = await mkdtemp(join(tmpdir(), "forge-index-"));
  try {
    const index = join(temp, "index");
    const run = (...args: string[]) => git(ws.path, args, index);
    const tree = await stageWorkingTree(ws.path, index);
    const args = ["diff", "--cached", "--no-ext-diff", "--no-textconv", ws.base];
    const file = join(temp, "changes.patch");
    await run(...args, "--binary", "--output=" + file);
    const patch = await readFile(file);
    const summary = await run(...args, "--stat");
    const digest = createHash("sha256").update(patch).digest("hex");
    diagnostic("git.patch", { action, digest: digest.slice(0, 12), bytes: patch.length, tree: tree.slice(0, 12) });
    if (action !== "diff") {
      if (action === "discard" ? revision !== digest : revision !== undefined && revision !== digest) {
        throw new Error("Changes updated. Refresh the diff first.");
      }
      if (action === "discard") {
        await git(ws.root, ["worktree", "remove", "--force", ws.path]);
        diagnostic("worktree.discarded");
      } else {
        if (ws.applied) throw new Error("No unapplied changes.");
        if (verifiedTree && tree !== verifiedTree) throw new Error("Code changed since verification. Run again.");
        if (patch.length) {
          const paths = (await run(...args, "--no-renames", "--name-only", "-z")).split("\0").filter(Boolean);
          const target = await workspaceTree(ws.root);
          const overlap = await git(ws.root, ["--literal-pathspecs", "diff", "--name-only", "-z", ws.base, target, "--", ...paths]);
          if (overlap) {
            diagnostic("git.merge.start", { count: overlap.split("\0").length - 1, targetTree: target.slice(0, 12) });
            const merged = await mergeTaskTree(ws, target, tree);
            diagnostic("git.merge.clean", { mergedTree: merged.slice(0, 12) });
            await git(ws.root, ["diff", "--binary", "--no-ext-diff", "--no-textconv", "--output=" + file, target, merged]);
          }
          const bytes = (await stat(file)).size;
          if (bytes) {
            await git(ws.root, ["apply", "--check", file]);
            await git(ws.root, ["apply", file]);
          }
          diagnostic("git.applied", { count: paths.length, bytes, merged: !!overlap });
        } else {
          diagnostic("git.applied", { count: 0, bytes: 0, merged: false });
        }
      }
    }
    return { tree, revision: digest, summary, diff: patch.subarray(0, 200000).toString("utf8"), truncated: patch.length > 200000 };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
