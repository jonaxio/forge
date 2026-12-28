import { access, constants, stat } from "node:fs/promises";
import { splitShellArgs } from "@forge/core";

export class AutomationBlocked extends Error {}

function overridesPermissions(args: string) {
  return splitShellArgs(args).some(token =>
    /^(?:-[sapPC]|--(?:sandbox|ask-for-approval|approve-for-me|full-auto|dangerously-bypass-approvals-and-sandbox|yolo|profile|permission-profile|add-dir|cd|worktree|remote|cloud)(?:=|$))/.test(token) ||
    /^(?:-c=?|--config=)?\s*(?:sandbox_mode|sandbox_workspace_write|approval_policy|permissions|default_permissions|profile)(?:\.|\s*=)/.test(token)
  );
}

export async function checkCodexPermissions(workspace: string, extraArgs: string) {
  if (overridesPermissions(extraArgs)) {
    throw new AutomationBlocked("Remove conflicting Codex permission or workspace flags from the model's extra arguments.");
  }
  try {
    if (!(await stat(workspace)).isDirectory()) throw new Error("Not a directory");
    await access(workspace, constants.X_OK);
  } catch {
    throw new AutomationBlocked("Automation workspace is unavailable. Check the directory and access permissions.");
  }
}
