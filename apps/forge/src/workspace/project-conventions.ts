import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectMemory } from "@forge/db";

export type DetectedProjectConventions = {
  detectedStack: string[];
  verifyCommands: string[];
  memories: ProjectMemory[];
};

async function pathExists(target: string): Promise<boolean> {
  return stat(target).then(() => true).catch(() => false);
}

async function isDirectory(target: string): Promise<boolean> {
  return stat(target).then((info) => info.isDirectory()).catch(() => false);
}

async function readTextHead(target: string, maxBytes = 64 * 1024): Promise<string | null> {
  const buf = await readFile(target).catch(() => null);
  if (!buf) return null;
  return buf.subarray(0, maxBytes).toString("utf8");
}

async function detectPackageManager(root: string): Promise<"pnpm" | "yarn" | "bun" | "npm"> {
  if (await pathExists(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (await pathExists(join(root, "bun.lockb")) || await pathExists(join(root, "bun.lock"))) return "bun";
  if (await pathExists(join(root, "yarn.lock"))) return "yarn";
  return "npm";
}

export async function detectProjectConventions(workspacePath: string): Promise<DetectedProjectConventions> {
  const stack = new Set<string>();
  const verifyCommands: string[] = [];
  const memories: ProjectMemory[] = [];
  const pushCommand = (cmd: string) => {
    if (!verifyCommands.includes(cmd)) verifyCommands.push(cmd);
  };
  const pushMemory = (text: string, keywords: string) => {
    if (!memories.some((item) => item.text === text)) {
      memories.push({ text, keywords, enabled: true });
    }
  };

  const [
    pkgRaw,
    hasGoMod,
    hasCargo,
    hasPyproject,
    hasPytestIni,
    hasMakefile,
    hasDevPy,
    agentsRaw,
    claudeRaw,
    hasDocsChangelog,
    hasRootChangelog,
    hasDocsSkills
  ] = await Promise.all([
    readTextHead(join(workspacePath, "package.json")),
    pathExists(join(workspacePath, "go.mod")),
    pathExists(join(workspacePath, "Cargo.toml")),
    pathExists(join(workspacePath, "pyproject.toml")),
    pathExists(join(workspacePath, "pytest.ini")),
    pathExists(join(workspacePath, "Makefile")),
    pathExists(join(workspacePath, "scripts/dev.py")),
    readTextHead(join(workspacePath, "AGENTS.md")),
    readTextHead(join(workspacePath, "CLAUDE.md")),
    pathExists(join(workspacePath, "docs/changelog.txt")),
    pathExists(join(workspacePath, "CHANGELOG.md")),
    isDirectory(join(workspacePath, "docs/skill"))
  ]);

  if (pkgRaw) {
    stack.add("node");
    try {
      const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const pm = await detectPackageManager(workspacePath);
      const run = (name: string) => (pm === "npm" ? `npm run ${name}` : `${pm} ${name}`);
      if (scripts.typecheck) pushCommand(run("typecheck"));
      if (scripts.lint) pushCommand(run("lint"));
      if (scripts.test) pushCommand(pm === "npm" ? "npm test" : `${pm} test`);
    } catch {
      // Ignore malformed package.json.
    }
  }

  if (hasGoMod) {
    stack.add("go");
    pushCommand("go test ./...");
  }

  if (hasCargo) {
    stack.add("rust");
    pushCommand("cargo test");
  }

  if (hasPyproject || hasPytestIni) {
    stack.add("python");
    pushCommand("pytest");
  }

  if (hasDevPy) {
    stack.add("dev-script");
    pushMemory(
      "Repository provides scripts/dev.py for project checks/commits; follow its workflow gates.",
      "dev.py, commit, gate, test"
    );
  } else if (hasMakefile) {
    stack.add("make");
  }

  const guideText = agentsRaw ?? claudeRaw;
  if (guideText) {
    const guideFile = agentsRaw ? "AGENTS.md" : "CLAUDE.md";
    pushMemory(
      `Read ${guideFile} before editing or running release/deploy commands.`,
      `${guideFile}, conventions, guidelines`
    );
    if (/\b(?:main|master)\b/i.test(guideText) && /deploy|部署|发布/i.test(guideText)) {
      pushMemory(
        "Deployment/release operations have strict branch constraints; verify current branch (e.g. main) before deploying.",
        "deploy, release, main, branch, 部署, 发布"
      );
    }
  }

  if (hasDocsChangelog || hasRootChangelog) {
    const changelogFile = hasDocsChangelog ? "docs/changelog.txt" : "CHANGELOG.md";
    pushMemory(
      `${changelogFile} is frequently appended by concurrent tasks; preserve both sides when resolving merge conflicts.`,
      `${changelogFile}, changelog, merge, conflict`
    );
  }

  if (hasDocsSkills) {
    pushMemory(
      "Repository stores operational playbooks under docs/skill/; check relevant SKILL.md files before patrol or release work.",
      "skill, docs/skill, patrol, deploy"
    );
  }

  return {
    detectedStack: [...stack],
    verifyCommands: verifyCommands.slice(0, 6),
    memories: memories.slice(0, 8)
  };
}
