import type { AutomationRun, OutdatedPeerInstance } from "@forge/sdk";
import type { Locale } from "../i18n";

const guidance: [RegExp, string, string][] = [
  [/^Invalid handoff/, "请重选接力预设。仅实现成员可写，规划在实现前，评审在实现后。", "Reselect a handoff preset. Only the implementer can write."],
  [/^Unknown Local CLI preset/, "找不到指定的本地工具，请重新选择模型。", "Select an available local CLI."],
  [/^Unsupported CLI reasoning effort/, "此工具尚未接入推理强度设置，请恢复默认值。", "Use the default reasoning effort for this CLI."],
  [/^Image input requires Codex CLI/,
    "上次执行时 Forge 拦截了图片。图片已保存，可点击「重试」重新发送。",
    "Forge blocked the image on the previous run. Select Retry to resend the saved image."],
  [/^Task image unavailable/, "找不到任务图片，请重新添加。", "Task image unavailable. Attach it again."],
  [/^Image upload failed/, "图片上传失败，请检查图片格式、大小和网络后重试。", "Image upload failed. Check the format, file size and connection."],
  [/^Workspace changed\. Edit and authorize/, "项目目录已变更，请重新编辑并授权。", "Workspace changed. Edit and authorize the automation again."],
  [/^Automation workspace is unavailable/, "无法进入项目目录，请检查路径和访问权限。", "Automation workspace is unavailable. Check the directory and access permissions."],
  [/^Codex permissions require Codex CLI/, "执行模型已变化，请在「直接自动改」中重新选择 Codex CLI 并核对权限。", "Select Codex CLI in automatic execution mode and review its permissions."],
  [/^Remove conflicting Codex permission/, "请移除模型额外参数中与自动化权限或工作目录冲突的选项。", "Remove conflicting Codex permission or workspace flags from the model's extra arguments."],
  [/^Check the model and project workspace/, "请检查模型配置和项目工作目录。", "Check the model and project workspace."],
  [/^Failed to start Local CLI\./, "未能启动本地 CLI，请确认工具已安装且在 PATH 中可用。", "Failed to start Local CLI. Check that the CLI is installed and available in PATH."],
  [/^Local CLI hit a rate limit or quota limit\./, "本地 CLI 触发配额或速率限制，请检查账号套餐余量或切换其他模型后重试。", "Local CLI hit a rate or quota limit. Check your plan quota or switch models."],
  [/^Local CLI authentication failed\./, "本地 CLI 登录或鉴权失效，请重新登录该工具或检查 API 凭据配置。", "Local CLI authentication failed. Sign in again or check your API credentials."],
  [/^Local CLI permission denied\./, "工作目录或本地工具权限不足，请检查项目目录访问权限与自动化执行授权。", "Local CLI lacked workspace or tool permissions. Check directory access and authorization."],
  [/^Local CLI network connection failed\./, "本地 CLI 网络连接异常，请检查本机网络或代理设置后重试。", "Local CLI network connection failed. Check your network or proxy settings."],
  [/^Local CLI exited with an error\./, "本地 CLI 执行异常退出，请展开下方「查看错误详情」排查具体报错。", "Local CLI exited with an error. Expand View error details below to inspect the failure."],
  [/^Local CLI failed\. Check login/, "本地 CLI 执行失败，请检查登录状态、工具和目录权限。", "Local CLI failed. Check login, tools and workspace access."],
  [/^Model request hit a rate limit or quota limit\./, "模型 API 触发配额或速率限制，请检查账户额度或切换其他模型。", "Model API hit a rate or quota limit. Check your API quota or switch models."],
  [/^Model API authentication failed\./, "模型 API 鉴权失败，请在模型设置中检查 API Key 与服务地址。", "Model API authentication failed. Check the API key and base URL in model settings."],
  [/^Model request network connection failed\./, "模型 API 网络连接异常，请检查网络或代理设置后重试。", "Model API network connection failed. Check your network or proxy settings."],
  [/^Model request failed\. Check model/, "模型请求失败，请检查模型设置和网络。", "Model request failed. Check model settings and connectivity."],
  [/^Executor returned empty output\./, "执行器未返回任何内容，请展开执行步骤或错误详情排查。", "The executor returned empty output. Check the execution steps or error details."],
  [/^No valid report\./, "未生成有效报告，请检查数据源访问权限和模型输出。", "No valid report. Check source access and model output."],
  [/^Select a workspace and an available Local CLI\./, "请选择可用的本地 CLI，并绑定项目工作目录。", "Select a project workspace and an available Local CLI."],
  [/^Choose a Local CLI with read-only support and a project workspace|^Select a workspace and a Local CLI with read-only support/,
    "请选择支持只读的本地 CLI，并绑定项目目录。",
    "Choose a Local CLI with read-only support and a project workspace."],
  [/^Select a Local CLI with read-only support or a Model API/,
    "请选择支持只读的本地 CLI 或模型 API。",
    "Select a Local CLI with read-only support or a Model API."],
  [/^Forge restarted during execution\./, "Forge 服务在执行期间重启，任务已中断。请确认工作区状态后继续或重试。", "Forge restarted during execution. Check workspace changes, then resume or retry."],
  [/^Forge restarted while planning\./, "Forge 服务在规划期间重启，请检查需求后重新启动自动闭环。", "Forge restarted while planning. Review the requirement and restart Auto-Loop."],
  [/^Server stopped during execution\. Check before retrying\.?$/, "Forge 服务在执行期间重启，本轮已中断。请检查工作区状态后继续或重新运行。", "Forge restarted during execution. Check workspace changes, then continue or retry."],
  [/^(failed to fetch|fetch failed|load failed|NetworkError when attempting to fetch resource\.?)$/i,
    "连接中断。请检查网络和 Forge 服务，刷新页面确认操作结果。",
    "Connection lost. Check your network and Forge server, then refresh to confirm the result."],
  [/^Unauthorized$| failed with status 401$/,
    "身份验证失败。请检查 Forge 访问凭据后重试。",
    "Check your Forge credentials and try again."],
  [/^Project ID already exists$/i, "项目 ID 已被使用，请换一个。", "This project ID is already in use. Choose another."],
  [/^Project already exists(:|$)/i,
    "已有同名项目，请换一个名称。", "Choose a different Project name. This one is already in use."],
  [/^(Selected )?Project (was )?not found(:|$)/i,
    "找不到该项目，请刷新后重新选择项目。", "Project not found. Refresh and select a Project again."],
  [/^Task not found$/,
    "找不到该任务，请刷新任务列表。", "Task not found. Refresh the Task list."],
  [/^Task configuration changed\. Start a new run\.$/,
    "任务配置已更改，无法沿用原计划。请从头重新执行。", "Task settings changed. Restart from the beginning to use the new settings."],
  [/^No saved execution plan\./,
    "本轮没有保存执行计划，请重新执行任务。", "No saved plan is available. Run the task again."],
  [/^Workflow Run is no longer retryable$/,
    "运行状态已变化，请刷新后查看最新一轮。", "The run changed. Refresh to see the latest result."],
  [/^Requirement not found$/,
    "找不到该需求，请刷新需求列表。", "Requirement not found. Refresh the Requirement list."],
  [/^(Selected )?Workflow file (was )?not found$/i,
    "找不到工作流文件，请重新选择或导入 .wf 文件。", "Select another Workflow File or import a .wf file."],
  [/^Model configuration (was not found|is required before .+)$/,
    "请在模型设置中添加或重新选择可用模型。", "Add or reselect a model in model settings."],
  [/^Model API key is required for this provider$/,
    "此服务商需要 API Key，请填写后再测试连接。", "Enter an API key for this provider, then test the connection."],
  [/^Project workspace directory is not configured$|^Configure an existing absolute project workspace directory before running\.$/,
    "请为项目选择一个已存在的工作目录，或填写其绝对路径。", "Select an existing Project directory or enter its absolute path."],
  [/^Project workspace directory is not a Git repository$|^Select the repository root for isolated execution\.$/,
    "请将项目工作目录设为 Git 仓库根目录。", "Set the Project workspace to the root of a Git repository."],
  [/^Changes updated\. Refresh the diff first\.$/,
    "文件已变化，请刷新并重新查看差异。", "Files changed. Refresh and review the diff again."],
  [/^No unapplied changes\.$/,
    "没有可应用的文件改动。", "No file changes to apply."],
  [/^Run again to verify this version\.$/,
    "当前版本尚未通过验证。请重新运行任务并验证后再应用。", "Run the task again to verify this version before applying it."],
  [/^(Task is already running|Already running)$/,
    "任务正在运行，请在任务详情中查看进度。", "Task already running. Open the Task to see progress."],
  [/^Stop execution first\.$/,
    "任务仍在运行，请先停止执行。", "Stop the running Task first."],
  [/^Stop running tasks first\.$/,
    "请先停止正在运行的任务。", "Stop running Tasks first."],
  [/^Wait for execution to finish\.$/,
    "请等待当前执行完成。", "Wait for execution to finish."],
  [/^Task already starting\.$/,
    "任务正在启动中，请稍候。", "Task is already starting."],
  [/^Task has not passed its checks\.$/,
    "任务尚未通过检查或仍有待处理指令，暂无法合入。", "Task has not passed its checks or still has pending instructions."],
  [/^Legacy workspace\. Review and remove it first\.$/,
    "旧版隔离目录未校验，请先在执行摘要中检查并移除。", "Legacy workspace. Review and remove it from the run summary first."],
  [/^Project directory in use\. Wait or choose an isolated worktree\.$/,
    "项目目录正被另一个任务占用，请等待其完成或改用独立目录 (Worktree)。",
    "Project directory is in use by another task. Wait for it to finish or use an isolated worktree."],
  [/^Remove the isolated worktree first\.$/,
    "请先检查并移除任务的隔离工作区。", "Review and remove the isolated worktree first."],
  [/^Stop running tasks and remove isolated worktrees first\.$/,
    "请先停止运行中的任务，检查并移除隔离工作区。", "Stop running Tasks, then review and remove isolated worktrees."],
  [/^Task changed\. Refresh before acceptance\./,
    "任务已变化，请重新核对差异后再完成任务。", "Task changed. Review the latest changes before marking it complete."],
  [/^(Code changed since verification|Project changed)\./,
    "代码有变化，请重新验证后再完成任务。", "Code changed. Run verification again before completing the task."],
  [/^Resolve pending instructions first\.$/,
    "请先处理任务中待执行的指令。", "Resolve pending Task instructions first."],
  [/^Task is not pending acceptance$/,
    "当前任务不在待确认状态，请刷新查看最新进度。", "Task is not awaiting confirmation. Refresh to check progress."],
  [/^Workflow Run (is no longer active|not found)$/,
    "找不到进行中的工作流运行记录，请刷新查看最新状态。", "No active Workflow Run found. Refresh to check its status."],
  [/^(Cron trigger requires a valid|Invalid) 5-field cronExpression$/,
    "请输入五段式 Cron 表达式，例如 0 9 * * *（每天 9 点）。", "Enter five cron fields, e.g. 0 9 * * * for 9 AM daily."],
  [/^Trigger is disabled$/,
    "请先启用触发器再运行。", "Enable the trigger before running it."],
  [/^Invalid .+ payload$/,
    "提交的内容格式有误，请检查必填项和输入格式。", "Check required fields and input formats, then try again."]
];

export function userError(error: unknown, locale: Locale, fallback?: string) {
  const message = (error instanceof Error ? error.message : typeof error === "string" ? error : "").trim();
  const conflicts = /^Conflicting local changes: (.+)$/.exec(message);
  if (conflicts) return locale === "zh"
    ? `项目中的这些文件也有改动，未写入任何文件。请先处理冲突，再重新应用。\n${conflicts[1]}`
    : `No files were applied. Resolve local changes in these files and try again.\n${conflicts[1]}`;
  const dirInUse = /^Project directory in use by "(.+)"\. Wait or choose an isolated worktree\.$/.exec(message);
  if (dirInUse) return locale === "zh"
    ? `项目目录正被任务「${dirInUse[1]}」占用，请等待其完成或改用独立目录 (Worktree)。`
    : `Project directory is in use by "${dirInUse[1]}". Wait for it to finish or use an isolated worktree.`;
  const budget = /^Workflow duration budget exceeded \((\d+)s\)/.exec(message);
  if (budget) return locale === "zh"
    ? `工作流已达到 ${budget[1]} 秒的总时长上限。请检查已有改动，确认剩余工作后再继续。`
    : `The workflow reached its ${budget[1]}s total time limit. Check existing changes before continuing.`;
  const timeout = /^(Workflow Node|Local CLI) "([^"]+)" timed out after (\d+)s( without progress)?(?: \(exhausted (\d+) retries\))?\.?$/.exec(message);
  if (timeout) {
    const [, kind, name, seconds, idle, retries] = timeout;
    const attempts = retries === undefined ? "" : locale === "zh" ? `（自动重试 ${retries} 次）` : ` (automatic retries: ${retries})`;
    if (idle) return locale === "zh"
      ? `${name} 连续 ${seconds} 秒没有新进展${attempts}。请检查命令是否卡住，再继续未完成的工作。`
      : `${name} made no progress for ${seconds}s${attempts}. Check for stalled commands before continuing.`;
    if (kind === "Local CLI") {
      return locale === "zh"
        ? `${name} 已达到 ${seconds} 秒的执行上限${attempts}。请先检查已有改动，再缩小本轮范围、调高超时时间，或点击「继续对话」沿用已有进度。`
        : `${name} reached its ${seconds}s time limit${attempts}. Check existing changes, then narrow the scope, increase the timeout, or continue the conversation.`;
    }
    return locale === "zh"
      ? `${name} 已达到 ${seconds} 秒的执行上限${attempts}。请先检查已有改动，再缩小本轮范围或调高节点超时时间。`
      : `${name} reached its ${seconds}s time limit${attempts}. Check existing changes, then narrow the scope or increase the node timeout.`;
  }
  const modelTimeout = /^Model request timed out after (\d+)s\.?$/.exec(message);
  if (modelTimeout) {
    const [, seconds] = modelTimeout;
    return locale === "zh"
      ? `模型请求已达到 ${seconds} 秒的执行上限。可在「编辑」中调高超时时间或缩小单次目标范围。`
      : `Model request reached its ${seconds}s time limit. Increase the timeout or narrow the scope.`;
  }
  const preservedOnRestart = /^Server stopped during execution\. Preserved progress before restart:\s*([\s\S]+)$/.exec(message);
  if (preservedOnRestart) {
    return locale === "zh"
      ? `Forge 服务在执行期间重启，已保留中断前的部分进度：\n\n${preservedOnRestart[1]}`
      : `Forge restarted during execution. Preserved progress before restart:\n\n${preservedOnRestart[1]}`;
  }
  const reported = /^Automation reported:\s*(.+)$/.exec(message);
  if (reported) {
    return locale === "zh"
      ? `巡检主动中止：${reported[1]}`
      : `Automation stopped: ${reported[1]}`;
  }
  const match = guidance.find(([pattern]) => pattern.test(message));
  if (match) return locale === "zh" ? match[1] : match[2];
  if (fallback && /^(Direct task|Task|Project|Git|Model|Local CLI|Execution settings|Workspace discovery|Trigger|Publisher|Workflow|Requirement|Decomposition result|Skill|Auto-Loop)\b[\w -]* failed( with status \d+)?$/.test(message)) return fallback;
  return message || fallback || (locale === "zh" ? "操作失败，请刷新后重试。" : "Refresh and try again.");
}

export function isRestartInterruptedError(message?: string | null): boolean {
  const text = (message ?? "").trim();
  if (!text) return false;
  return (
    /^Forge restarted during execution\./i.test(text) ||
    /^Server stopped during execution\./i.test(text)
  );
}

export function isRestartInterruptedAutomationRun(run: AutomationRun): boolean {
  if (run.status !== "failed" && run.status !== "partial") return false;
  if (run.result.interruptedByRestart) return true;
  if (isRestartInterruptedError(run.result.summary)) return true;
  const detail = run.result.errorDetail ?? "";
  if (
    run.status === "failed" &&
    detail.includes("Antigravity did not return a successful result.") &&
    /\berror:\s*interrupted\b/i.test(detail)
  ) {
    return true;
  }
  return false;
}

function isLegacyTenMinuteTimeoutRun(run: AutomationRun): boolean {
  if (
    run.status !== "failed" ||
    run.result.errorDetail ||
    run.result.summary !== "Local CLI failed. Check login, tools and workspace access." ||
    !run.finishedAt
  ) {
    return false;
  }
  const elapsedSec = (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000;
  return elapsedSec >= 595 && elapsedSec <= 660;
}

export function formatFailedAutomationSummary(run: AutomationRun, locale: Locale): string {
  if (isRestartInterruptedAutomationRun(run)) {
    if (/^Server stopped during execution\. Preserved progress before restart:/i.test(run.result.summary.trim())) {
      return userError(run.result.summary, locale);
    }
    if (run.result.taskId) {
      return locale === "zh"
        ? "Forge 服务重启导致原执行中断。"
        : "Forge restarted and interrupted the original run.";
    }
    if (run.result.sessionId) {
      return locale === "zh"
        ? "Forge 服务在执行期间重启，导致本轮中断。重启前的 CLI 会话与步骤记录已保留，可直接点击「继续对话」接着当前进度完成剩余工作。"
        : "Forge restarted during execution and interrupted this run. Your prior CLI session and steps were preserved — click Continue conversation to pick up where it stopped.";
    }
    return locale === "zh"
      ? "Forge 服务在执行期间重启，导致本轮中断。请确认工作区状态后点击「重新运行」。"
      : "Forge restarted during execution and interrupted this run. Review workspace changes, then click Retry.";
  }
  if (isLegacyTenMinuteTimeoutRun(run)) {
    return locale === "zh"
      ? "本次执行在满 10 分钟时触及旧版后台实例的超时上限被中断（并非登录或权限错误）。升级后台托管实例后默认超时将提升至 30 分钟。"
      : "This run hit the legacy 10-minute timeout on an older background instance (not a login or permission error). Upgrade the managed background instance for the 30-minute default timeout.";
  }
  return userError(run.result.summary, locale);
}

export function formatAutomationRunSummary(run: AutomationRun, locale: Locale): string {
  if (run.status === "failed" || run.status === "blocked") {
    return formatFailedAutomationSummary(run, locale);
  }
  if (run.status === "partial" && isRestartInterruptedAutomationRun(run)) {
    return formatFailedAutomationSummary(run, locale);
  }
  if (run.status === "cancelled") {
    return locale === "zh" ? "已手动停止本次执行。" : "Run stopped by user.";
  }
  return run.result.summary;
}

export function formatFailedAutomationHint(run: AutomationRun, zh: boolean): string | null {
  if (run.status !== "failed" && run.status !== "blocked" && run.status !== "partial") return null;
  if (run.result.codexSandbox && run.result.codexSandbox !== "workspace-write" && run.result.sessionId) {
    return zh
      ? "已保留中断前的 CLI 会话与步骤记录，点击「继续对话」将在工作区只写沙箱下安全续接上下文。"
      : "CLI session and steps were saved — clicking Continue conversation resumes the context safely inside the workspace-write sandbox.";
  }
  if (run.result.sessionId) {
    if (run.result.mode === "execute") {
      return zh
        ? "已保留中断前的 CLI 会话与步骤记录，可点击「继续对话」接着当前进度收尾；重试前请先检查工作区是否已有变更。"
        : "CLI session and steps before interruption were saved — click Continue conversation to pick up where it stopped, and check workspace changes before retrying.";
    }
    return zh
      ? "已保留中断前的 CLI 会话与步骤记录，可点击「继续对话」继续排查。"
      : "CLI session and steps before interruption were saved — click Continue conversation to inspect or resume.";
  }
  if (run.result.mode === "execute") {
    return zh
      ? "重试前请检查工作区是否已有变更。"
      : "Check for workspace changes before retrying.";
  }
  return null;
}

export function formatLegacyPeerWarning(
  outdatedPeers: OutdatedPeerInstance[] | undefined,
  zh: boolean
): string {
  const legacyPeers = outdatedPeers?.filter((peer) => peer.legacySchedulerRisk) ?? [];
  if (legacyPeers.length === 0) return "";
  const ports = legacyPeers.map((peer) => `:${peer.port}`).join(", ");
  return zh
    ? `检测到共享数据库的后台实例（端口 ${ports}）仍为旧版本，可能按旧版 10 分钟超时逻辑抢先执行定时任务。请在仓库根目录运行 pnpm bootstrap:upgrade 同步更新后台实例。`
    : `Background instance (${ports}) shares this database on an older build and may claim scheduled runs with legacy 10-minute limits. Run pnpm bootstrap:upgrade in the repo root to update it.`;
}
