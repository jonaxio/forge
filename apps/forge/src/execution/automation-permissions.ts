import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  missingCodexCapabilities, splitShellArgs, type CodexCapability, type CodexSandbox
} from "@forge/core";

export class AutomationBlocked extends Error {}

function overridesPermissions(args: string) {
  return splitShellArgs(args).some(token =>
    /^(?:-[sapPC]|--(?:sandbox|ask-for-approval|approve-for-me|full-auto|dangerously-bypass-approvals-and-sandbox|yolo|profile|permission-profile|add-dir|cd|worktree|remote|cloud)(?:=|$))/.test(token) ||
    /^(?:-c=?|--config=)?\s*(?:sandbox_mode|sandbox_workspace_write|approval_policy|permissions|default_permissions|profile)(?:\.|\s*=)/.test(token)
  );
}

async function writableDirectory(path: string) {
  if (!(await stat(path)).isDirectory()) throw new Error("Not a directory");
  await access(path, constants.W_OK | constants.X_OK);
}

async function checkGit(workspace: string) {
  const { stdout } = await promisify(execFile)("git",
    ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
    { cwd: workspace, timeout: 5000 });
  for (const directory of stdout.trimEnd().split(/\r?\n/)) await writableDirectory(directory);
}

function checkListen() {
  return new Promise<void>((resolve, reject) => {
    const server = createServer(socket => socket.destroy());
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => server.close(() => resolve()));
  });
}

export async function checkCodexPermissions(
  workspace: string, sandbox: CodexSandbox, required: CodexCapability[], extraArgs: string
) {
  if (overridesPermissions(extraArgs)) {
    throw new AutomationBlocked("Remove conflicting Codex permission or workspace flags from the model's extra arguments.");
  }
  const missing = missingCodexCapabilities(sandbox, required);
  if (missing.length) {
    throw new AutomationBlocked(`Codex sandbox ${sandbox} lacks required permissions: ${missing.join(", ")}. Edit the automation and review its permissions.`);
  }
  // Probe the host without modifying project files or contacting external services.
  let check = "workspace";
  try {
    await writableDirectory(workspace);
    for (const capability of required) {
      check = capability;
      if (capability === "listen") await checkListen();
      if (capability === "git-write") await checkGit(workspace);
      if (capability === "agents-write") {
        await writableDirectory(join(workspace, ".agents")).catch(error => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    }
  } catch {
    throw new AutomationBlocked(`Host permission check failed: ${check}. Check the workspace and local permissions.`);
  }
}
