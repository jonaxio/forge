import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const COLLAB_REL_DIR = ".forge/collab";

export type CollabParticipant = {
  id: string;
  label: string;
  role?: string | null;
  scope?: string[];
};

export function isCollabPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return normalized === COLLAB_REL_DIR || normalized.startsWith(COLLAB_REL_DIR + "/");
}

export async function initCollabDir(
  rootWorkspacePath: string,
  input: {
    goal?: string;
    participants: CollabParticipant[];
    title: string;
  }
): Promise<string> {
  const collabDir = join(rootWorkspacePath, ".forge", "collab");
  await mkdir(collabDir, { recursive: true });

  const participantLines = input.participants.map((participant) => {
    const details = [
      participant.scope?.length ? `scope: ${participant.scope.join(", ")}` : "",
      participant.role?.trim() ? `focus: ${participant.role.trim()}` : ""
    ].filter(Boolean);
    return `- \`${participant.id}\` (${participant.label})${details.length ? ` — ${details.join(" | ")}` : ""}`;
  });

  const readme = [
    `# Forge Shared Collaboration Workspace`,
    "",
    `Task: ${input.title}`,
    ...(input.goal?.trim() ? ["", "Goal:", input.goal.trim().slice(0, 2000)] : []),
    "",
    "## Participants",
    ...participantLines,
    "",
    "## How to use this directory",
    `- \`${COLLAB_REL_DIR}/\` is shared across all parallel agents in this run and is excluded from Git diffs and merges.`,
    `- Write or read shared interfaces, API schemas, exported symbols, or assumptions in \`${COLLAB_REL_DIR}/contracts.md\`.`,
    `- Record your progress, exports, or integration notes in \`${COLLAB_REL_DIR}/notes-<your-id>.md\`.`,
    "- Do not store secrets or credentials here."
  ].join("\n") + "\n";

  await writeFile(join(collabDir, "README.md"), readme, "utf8");

  const contractsPath = join(collabDir, "contracts.md");
  const existingContracts = await readFile(contractsPath, "utf8").catch(() => null);
  if (existingContracts === null) {
    await writeFile(
      contractsPath,
      "# Shared Contracts\n\nRecord shared types, API shapes, file boundaries, and interface agreements here.\n",
      "utf8"
    );
  }

  return collabDir;
}

export async function linkCollabDir(
  sharedCollabDir: string,
  workerWorkspacePath: string
): Promise<void> {
  const target = resolve(sharedCollabDir);
  const linkPath = join(workerWorkspacePath, ".forge", "collab");
  if (resolve(linkPath) === target) {
    return;
  }
  await mkdir(dirname(linkPath), { recursive: true });
  const existing = await lstat(linkPath).catch(() => null);
  if (existing) {
    await rm(linkPath, { recursive: true, force: true });
  }
  await symlink(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

export async function unlinkCollabDir(workerWorkspacePath: string): Promise<void> {
  const linkPath = join(workerWorkspacePath, ".forge", "collab");
  const existing = await lstat(linkPath).catch(() => null);
  if (!existing) {
    return;
  }
  await rm(linkPath, { recursive: true, force: true }).catch(() => undefined);
  const parentDir = join(workerWorkspacePath, ".forge");
  const remaining = await readdir(parentDir).catch(() => null);
  if (remaining && remaining.length === 0) {
    await rm(parentDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function cleanupCollabDir(rootWorkspacePath: string): Promise<void> {
  await unlinkCollabDir(rootWorkspacePath);
}

export function formatCollabPromptHint(participantId?: string): string {
  const notesFile = participantId ? `${COLLAB_REL_DIR}/notes-${participantId}.md` : `${COLLAB_REL_DIR}/notes-<id>.md`;
  return `Shared collaboration directory: \`${COLLAB_REL_DIR}/\` (excluded from code diffs). Read \`${COLLAB_REL_DIR}/README.md\` and \`${COLLAB_REL_DIR}/contracts.md\` to align shared interfaces, and write cross-agent notes to \`${notesFile}\` if helpful.`;
}
