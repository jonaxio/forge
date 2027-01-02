import { scopesOverlap, validScope } from "@forge/core";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isCollabPath, linkCollabDir, unlinkCollabDir } from "../workspace/collab-dir.js";
import { createTaskWorkspace, workspaceTree } from "../workspace/task-workspace.js";

export type WorkerScope = { nodeId: string; paths: string[] };

export type ParallelMergeOutcome = {
  appliedWorkers: string[];
  clean: boolean;
  conflicts: string[];
};

const exec = promisify(execFile);

async function git(cwd: string, ...args: string[]) {
  const { stdout } = await exec("git", args, { cwd, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
  return stdout;
}

function scopePath(path: string) {
  return path.trim().replace(/\/$/, "");
}

function contains(scope: string, path: string) {
  return path === scope || path.startsWith(scope + "/");
}

function sanitizeRefSegment(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export function parallelBaselineRef(runId: string) {
  return `refs/worktree/forge/dev-base-${sanitizeRefSegment(runId)}`;
}

export function parallelWorkerRef(runId: string, nodeId: string) {
  return `refs/worktree/forge/dev-worker-${sanitizeRefSegment(runId)}-${sanitizeRefSegment(nodeId)}`;
}

async function resolveRefCommit(workspacePath: string, ref: string): Promise<string | null> {
  try {
    return (await git(workspacePath, "rev-parse", "--verify", ref)).trim();
  } catch {
    return null;
  }
}

async function commitTree(workspacePath: string, tree: string, parent: string, message: string) {
  return (await git(
    workspacePath,
    "-c", "user.name=Forge",
    "-c", "user.email=forge@localhost",
    "commit-tree", tree, "-p", parent, "-m", message
  )).trim();
}

export function validateParallelScopes(workers: WorkerScope[]) {
  if (workers.length < 2 || new Set(workers.map(worker => worker.nodeId)).size !== workers.length) {
    throw new Error("Parallel development requires at least two distinct workers.");
  }
  const scopes: string[] = [];
  for (const { nodeId, paths } of workers) {
    if (!nodeId.trim() || !paths.length) throw new Error("Assign paths to each parallel worker.");
    for (const raw of paths) {
      const path = scopePath(raw).normalize().toLowerCase();
      if (!validScope(raw)) {
        throw new Error("Use repository-relative files or directories without globs.");
      }
      if (scopes.some(other => scopesOverlap(path, other))) {
        throw new Error("Parallel worker paths must not overlap.");
      }
      scopes.push(path);
    }
  }
}

function validateWorkerBatchScopes(workers: WorkerScope[], allowSingle = false) {
  if (!allowSingle) {
    validateParallelScopes(workers);
    return;
  }
  if (!workers.length || new Set(workers.map(worker => worker.nodeId)).size !== workers.length) {
    throw new Error("Parallel development requires distinct workers.");
  }
  const scopes: string[] = [];
  for (const { nodeId, paths } of workers) {
    if (!nodeId.trim() || !paths.length) throw new Error("Assign paths to each parallel worker.");
    for (const raw of paths) {
      const path = scopePath(raw).normalize().toLowerCase();
      if (!validScope(raw)) {
        throw new Error("Use repository-relative files or directories without globs.");
      }
      if (scopes.some(other => scopesOverlap(path, other))) {
        throw new Error("Parallel worker paths must not overlap.");
      }
      scopes.push(path);
    }
  }
}

async function listChangedFiles(cwd: string, base: string, tree: string) {
  const raw = await git(cwd, "diff", "--no-renames", "--no-ext-diff", "--no-textconv", base, tree, "--name-only", "-z");
  return raw.split("\0").filter((file) => Boolean(file) && !isCollabPath(file));
}

function assertFilesWithinScope(nodeId: string, files: string[], scopes: string[]) {
  const outside = files.filter(file => !scopes.some(scope => contains(scope, file)));
  if (outside.length > 0) {
    throw new Error(
      `Parallel worker ${nodeId} modified files outside its assigned paths: ${outside.slice(0, 5).join(", ")}${outside.length > 5 ? " ..." : ""}.`
    );
  }
}

async function applyTreesToWorkspace(
  workspacePath: string,
  base: string,
  entries: Array<{ nodeId: string; scopes: string[]; tree: string }>,
  signal?: AbortSignal
): Promise<ParallelMergeOutcome> {
  const temp = await mkdtemp(join(tmpdir(), "forge-merge-"));
  try {
    const patches: Array<{ nodeId: string; path: string; tree: string }> = [];
    for (const { nodeId, scopes, tree } of entries) {
      signal?.throwIfAborted();
      const files = await listChangedFiles(workspacePath, base, tree);
      if (!files.length) continue;
      assertFilesWithinScope(nodeId, files, scopes);
      const patch = join(temp, patches.length + ".patch");
      await git(
        workspacePath,
        "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--binary",
        base, tree, "--output=" + patch, "--", ...files
      );
      patches.push({ nodeId, path: patch, tree });
    }
    if (!patches.length) {
      return { appliedWorkers: [], clean: true, conflicts: [] };
    }
    const baseline = (await git(workspacePath, "rev-parse", base + "^{tree}")).trim();
    if (await workspaceTree(workspacePath) !== baseline) {
      throw new Error("Task workspace changed during parallel development. Merge cancelled.");
    }
    const patchPaths = patches.map(item => item.path);
    try {
      // Check all workers together before applying any change to the isolated task.
      await git(workspacePath, "apply", "--check", ...patchPaths);
      signal?.throwIfAborted();
      await git(workspacePath, "apply", ...patchPaths);
      return {
        appliedWorkers: patches.map(item => item.nodeId),
        clean: true,
        conflicts: []
      };
    } catch {
      // Fall back to sequential 3-way tree merges so adjacent non-overlapping edits can merge cleanly.
      let mergedTree = baseline;
      let mergedCommit = base;
      const conflicts: string[] = [];
      const appliedWorkers: string[] = [];
      for (const item of patches) {
        signal?.throwIfAborted();
        const workerCommit = await commitTree(workspacePath, item.tree, base, `Forge parallel worker ${item.nodeId}`);
        try {
          const result = await git(
            workspacePath,
            "-c", "merge.renames=false", "merge-tree", "--write-tree",
            "--name-only", "--no-messages", "-z", "--merge-base=" + base, mergedCommit, workerCommit
          );
          mergedTree = result.split("\0")[0]!.trim();
          mergedCommit = await commitTree(workspacePath, mergedTree, base, `Forge parallel merge ${item.nodeId}`);
          appliedWorkers.push(item.nodeId);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === 1 &&
            "stdout" in error &&
            typeof error.stdout === "string"
          ) {
            const parts = error.stdout.split("\0").filter(Boolean);
            const candidateTree = parts[0]?.trim() ?? "";
            if (/^[0-9a-f]{40,64}$/i.test(candidateTree) && parts.length > 1) {
              mergedTree = candidateTree;
              mergedCommit = await commitTree(workspacePath, mergedTree, base, `Forge parallel conflict ${item.nodeId}`);
              conflicts.push(...parts.slice(1));
              appliedWorkers.push(item.nodeId);
              continue;
            }
          }
          throw error;
        }
      }
      const combinedPatch = join(temp, "combined.patch");
      await git(
        workspacePath,
        "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--binary",
        baseline, mergedTree, "--output=" + combinedPatch
      );
      if ((await stat(combinedPatch)).size > 0) {
        signal?.throwIfAborted();
        await git(workspacePath, "apply", "--whitespace=nowarn", "--check", combinedPatch);
        await git(workspacePath, "apply", "--whitespace=nowarn", combinedPatch);
      }
      const uniqueConflicts = [...new Set(conflicts)];
      return {
        appliedWorkers,
        clean: uniqueConflicts.length === 0,
        conflicts: uniqueConflicts
      };
    }
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}

export async function createParallelWorkspaces(
  workspacePath: string,
  workers: WorkerScope[],
  options?: {
    allowSingleWorker?: boolean;
    baseCommit?: string;
    runId?: string;
    sharedCollabDir?: string;
  }
) {
  validateWorkerBatchScopes(workers, Boolean(options?.allowSingleWorker));
  const branches = new Map<string, { path: string; scopes: string[]; snapshotTree?: string }>();
  const existingBase =
    options?.baseCommit ??
    (options?.runId ? await resolveRefCommit(workspacePath, parallelBaselineRef(options.runId)) : null);
  let base: string = existingBase ?? "snapshot";

  async function cleanup() {
    const failures: unknown[] = [];
    for (const [nodeId, { path }] of branches) {
      try {
        await unlinkCollabDir(path).catch(() => undefined);
        await git(workspacePath, "worktree", "remove", "--force", path);
        branches.delete(nodeId);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Failed to clean up parallel worktrees.");
  }

  try {
    for (const { nodeId, paths } of workers) {
      const workspace = await createTaskWorkspace(workspacePath, base);
      base = workspace.base;
      if (options?.sharedCollabDir) {
        await linkCollabDir(options.sharedCollabDir, workspace.path);
      }
      branches.set(nodeId, { path: workspace.path, scopes: paths.map(scopePath) });
    }
    if (options?.runId && base !== "snapshot") {
      await git(workspacePath, "update-ref", parallelBaselineRef(options.runId), base);
    }
  } catch (error) {
    await cleanup();
    throw error;
  }

  function pathFor(nodeId: string) {
    const branch = branches.get(nodeId);
    if (!branch) throw new Error("Parallel worker workspace is unavailable.");
    return branch.path;
  }

  async function resetWorker(nodeId: string) {
    const branch = branches.get(nodeId);
    if (!branch) throw new Error("Parallel worker workspace is unavailable.");
    await unlinkCollabDir(branch.path).catch(() => undefined);
    await git(branch.path, "reset", "--hard", base);
    await git(branch.path, "clean", "-fd");
    if (options?.sharedCollabDir) {
      await linkCollabDir(options.sharedCollabDir, branch.path);
    }
    branch.snapshotTree = undefined;
  }

  async function captureWorker(nodeId: string) {
    const branch = branches.get(nodeId);
    if (!branch) throw new Error("Parallel worker workspace is unavailable.");
    const tree = await workspaceTree(branch.path);
    const files = await listChangedFiles(branch.path, base, tree);
    assertFilesWithinScope(nodeId, files, branch.scopes);
    branch.snapshotTree = tree;
    if (options?.runId) {
      const commit = await commitTree(workspacePath, tree, base, `Forge parallel worker ${nodeId}`);
      await git(workspacePath, "update-ref", parallelWorkerRef(options.runId, nodeId), commit);
    }
    return { files, tree };
  }

  async function merge(signal?: AbortSignal): Promise<ParallelMergeOutcome> {
    if (branches.size !== workers.length) throw new Error("Parallel workspaces are incomplete.");
    const entries: Array<{ nodeId: string; scopes: string[]; tree: string }> = [];
    for (const [nodeId, branch] of branches) {
      signal?.throwIfAborted();
      const tree = branch.snapshotTree ?? await workspaceTree(branch.path);
      entries.push({ nodeId, scopes: branch.scopes, tree });
    }
    return applyTreesToWorkspace(workspacePath, base, entries, signal);
  }

  return { base, captureWorker, cleanup, merge, pathFor, resetWorker };
}

export async function mergeSavedParallelWorkspaces(
  workspacePath: string,
  runId: string,
  workers: WorkerScope[],
  signal?: AbortSignal
): Promise<ParallelMergeOutcome> {
  validateParallelScopes(workers);
  const base = await resolveRefCommit(workspacePath, parallelBaselineRef(runId));
  if (!base) {
    throw new Error("Parallel workspaces unavailable. Restart the task.");
  }
  const entries: Array<{ nodeId: string; scopes: string[]; tree: string }> = [];
  for (const { nodeId, paths } of workers) {
    signal?.throwIfAborted();
    const commit = await resolveRefCommit(workspacePath, parallelWorkerRef(runId, nodeId));
    if (!commit) {
      throw new Error(`Saved parallel workspace snapshot is unavailable for ${nodeId}. Restart the task.`);
    }
    const tree = (await git(workspacePath, "rev-parse", `${commit}^{tree}`)).trim();
    entries.push({ nodeId, scopes: paths.map(scopePath), tree });
  }
  return applyTreesToWorkspace(workspacePath, base, entries, signal);
}

export async function cleanupSavedParallelRefs(
  workspacePath: string,
  runId: string,
  nodeIds: string[]
) {
  const refs = [parallelBaselineRef(runId), ...nodeIds.map(nodeId => parallelWorkerRef(runId, nodeId))];
  for (const ref of refs) {
    await git(workspacePath, "update-ref", "-d", ref).catch(() => undefined);
  }
}
