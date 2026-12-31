export function nvmCliDirectories(
  root: string,
  versions: string[],
  activeBin?: string
): string[] {
  const bins = versions
    .filter(version => /^v\d+\.\d+\.\d+$/.test(version))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map(version => `${root}/${version}/bin`);
  return activeBin ? [activeBin, ...bins] : bins;
}

export const localCliPresetIds = [
  "claude",
  "codex",
  "opencode",
  "agy",
  "gemini",
  "cursor",
  "dsh",
  "pi",
  "trae",
  "copilot",
  "custom"
] as const;

export type LocalCliPresetId = (typeof localCliPresetIds)[number];

export const localCliPermissionModes = ["default", "auto-approve"] as const;
export type LocalCliPermissionMode = (typeof localCliPermissionModes)[number];

export const codexAutomationSandboxes = ["danger-full-access", "workspace-write-network"] as const;
export const defaultCodexAutomationSandbox = codexAutomationSandboxes[0];
export type CodexAutomationSandbox = (typeof codexAutomationSandboxes)[number];
export type CodexSandbox = CodexAutomationSandbox | "workspace-write";

export const reasoningEfforts = ["low", "medium", "high"] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (reasoningEfforts as readonly string[]).includes(value);
}

export function supportsReasoningEffort(input: {
  executorType: "local-cli" | "model-api";
  localCliPreset?: string | null;
  modelProvider?: string | null;
}): boolean {
  if (input.executorType === "local-cli") {
    return Boolean(getLocalCliPreset(input.localCliPreset)?.effortArgPrefix);
  }
  return input.modelProvider === "openai";
}

export type LocalCliPreset = {
  id: LocalCliPresetId;
  name: string;
  description: string;
  binary: string;
  aliases?: string[];
  candidatePaths: string[];
  versionArgs: string[];
  promptTransport: "stdin" | "arg";
  imageTransport: "--image" | "--file" | "@file" | "content-blocks" | "prompt-path";
  effortArgPrefix?: string;
  supportsModelFlag: boolean;
  supportsAutoApprove: boolean;
  readOnlyArgs?: string;
  streamProtocol?: "claude" | "codex" | "agy" | "dsh";
  supportsSessionResume?: boolean;
  docsHint: string;
};

function standardPaths(...names: string[]) {
  return [
    "~/.local/bin",
    "~/.local/npm-global/bin",
    "~/.bun/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin"
  ].flatMap((dir) => names.map((name) => `${dir}/${name}`));
}

const traeAliases = ["traex", "trae-cli", "trae-agent"];

export const localCliPresets: readonly LocalCliPreset[] = [
  {
    id: "claude",
    imageTransport: "content-blocks",
    effortArgPrefix: "--effort ",
    readOnlyArgs: "--tools Read,Grep,Glob",
    name: "Claude Code",
    description: "Anthropic Claude Code CLI (claude -p)",
    binary: "claude",
    candidatePaths: [
      "~/.claude/local/claude",
      ...standardPaths("claude")
    ],
    versionArgs: ["--version"],
    promptTransport: "stdin",
    supportsModelFlag: true,
    supportsAutoApprove: true,
    streamProtocol: "claude",
    supportsSessionResume: true,
    docsHint: "claude -p --output-format stream-json --verbose"
  },
  {
    id: "codex",
    imageTransport: "--image",
    effortArgPrefix: "-c model_reasoning_effort=",
    readOnlyArgs: '--sandbox read-only -c approval_policy="never"',
    name: "Codex CLI",
    description: "OpenAI Codex CLI (codex exec)",
    binary: "codex",
    candidatePaths: standardPaths("codex"),
    versionArgs: ["--version"],
    promptTransport: "stdin",
    supportsModelFlag: true,
    supportsAutoApprove: true,
    streamProtocol: "codex",
    supportsSessionResume: true,
    docsHint: "codex exec --json --skip-git-repo-check -"
  },
  {
    id: "opencode",
    imageTransport: "--file",
    name: "OpenCode",
    description: "OpenCode CLI (opencode run)",
    binary: "opencode",
    candidatePaths: [
      "~/.opencode/bin/opencode",
      ...standardPaths("opencode")
    ],
    versionArgs: ["--version"],
    promptTransport: "arg",
    supportsModelFlag: true,
    supportsAutoApprove: false,
    docsHint: "opencode run <prompt>"
  },
  {
    id: "agy",
    streamProtocol: "agy",
    supportsSessionResume: true,
    effortArgPrefix: "--effort ",
    readOnlyArgs: `--settings '{"permissions":{"deny":["command(*)","write_file(*)"]}}'`,
    imageTransport: "prompt-path",
    name: "Antigravity CLI",
    description: "Google Antigravity CLI (agy -p)",
    binary: "agy",
    candidatePaths: [
      "~/.gemini/antigravity-cli/bin/agy",
      ...standardPaths("agy")
    ],
    versionArgs: ["--version"],
    promptTransport: "arg",
    supportsModelFlag: true,
    supportsAutoApprove: true,
    docsHint: "agy --output-format stream-json -p='<prompt>'"
  },
  {
    id: "gemini",
    imageTransport: "prompt-path",
    name: "Gemini CLI",
    description: "Google Gemini CLI (gemini -p)",
    binary: "gemini",
    candidatePaths: standardPaths("gemini"),
    versionArgs: ["--version"],
    promptTransport: "arg",
    supportsModelFlag: true,
    supportsAutoApprove: true,
    docsHint: "gemini -p <prompt>"
  },
  {
    id: "cursor",
    imageTransport: "prompt-path",
    name: "Cursor Agent",
    description: "Cursor CLI Agent (cursor agent -p)",
    binary: "cursor",
    candidatePaths: standardPaths("cursor"),
    versionArgs: ["agent", "--version"],
    promptTransport: "arg",
    supportsModelFlag: false,
    supportsAutoApprove: true,
    docsHint: "cursor agent -p <prompt>"
  },
  {
    id: "dsh",
    streamProtocol: "dsh",
    supportsSessionResume: true,
    imageTransport: "prompt-path",
    readOnlyArgs: "--permission-mode read-only --approval-policy never",
    name: "DeepSeek Harness (dsh)",
    description: "DeepSeek Harness headless profile",
    binary: "dsh",
    candidatePaths: standardPaths("dsh"),
    versionArgs: ["--version"],
    promptTransport: "stdin",
    supportsModelFlag: false,
    supportsAutoApprove: true,
    docsHint: "dsh headless -"
  },
  {
    id: "pi",
    imageTransport: "@file",
    readOnlyArgs: "--no-extensions --tools read,grep,find,ls",
    name: "Pi Coding Agent",
    description: "Pi CLI (pi --print)",
    binary: "pi",
    candidatePaths: standardPaths("pi"),
    versionArgs: ["--version"],
    promptTransport: "stdin",
    supportsModelFlag: true,
    supportsAutoApprove: false,
    docsHint: "pi --print --no-session"
  },
  {
    id: "trae",
    effortArgPrefix: "-c model_reasoning_effort=",
    imageTransport: "--image",
    readOnlyArgs: "--sandbox read-only",
    name: "TRAE CLI",
    description: "TRAE CLI (traecli exec)",
    binary: "traecli",
    aliases: traeAliases,
    candidatePaths: standardPaths("traecli", ...traeAliases),
    versionArgs: ["--version"],
    promptTransport: "stdin",
    supportsModelFlag: true,
    supportsAutoApprove: true,
    docsHint: "traecli exec --skip-git-repo-check -"
  },
  {
    id: "copilot",
    imageTransport: "prompt-path",
    readOnlyArgs: "--available-tools=view --allow-tool=read",
    name: "GitHub Copilot CLI",
    description: "GitHub Copilot CLI (copilot -p)",
    binary: "copilot",
    candidatePaths: standardPaths("copilot"),
    versionArgs: ["--version"],
    promptTransport: "arg",
    supportsModelFlag: true,
    supportsAutoApprove: true,
    docsHint: "copilot --silent -p <prompt>"
  },
  {
    id: "custom",
    imageTransport: "prompt-path",
    name: "Custom Local CLI",
    description: "Custom executable or command template (supports {prompt} or stdin)",
    binary: "",
    candidatePaths: [],
    versionArgs: [],
    promptTransport: "stdin",
    supportsModelFlag: false,
    supportsAutoApprove: false,
    docsHint: "my-cli --prompt {prompt}"
  }
] as const;

export function getLocalCliPreset(
  presetId: string | null | undefined
): LocalCliPreset | null {
  if (!presetId) {
    return null;
  }

  return (
    localCliPresets.find((preset) => preset.id === presetId.trim().toLowerCase()) ??
    null
  );
}

export function isLocalCliPresetId(value: string): value is LocalCliPresetId {
  return localCliPresets.some((preset) => preset.id === value);
}

export type LocalCliInvocationInput = {
  imagePaths?: string[];
  presetId: LocalCliPresetId;
  prompt: string;
  binaryPath?: string;
  commandOverride?: string;
  cwd?: string;
  extraArgs?: string;
  model?: string;
  permissionMode?: LocalCliPermissionMode;
  codexSandbox?: CodexSandbox;
  streamJson?: boolean;
  sessionId?: string | null;
};

export type LocalCliInvocation = {
  command: string;
  args: string[];
  stdin: string | null;
  cwd?: string;
};

export function buildLocalCliInvocation(
  input: LocalCliInvocationInput
): LocalCliInvocation {
  const preset = getLocalCliPreset(input.presetId);
  if (!preset) throw new Error(`Unknown Local CLI preset: ${input.presetId}`);
  const paths = input.imagePaths ?? [];
  const transport = preset.imageTransport;
  const imageArgs = transport === "@file" ? paths.map(path => "@" + path)
    : transport === "--image" || transport === "--file" ? paths.flatMap(path => [transport, path]) : [];
  const prompt = !paths.length || transport !== "prompt-path" ? input.prompt : [
    input.prompt,
    "Read the following image files with your image viewer before answering. If access or vision is unavailable, say so explicitly.",
    ...paths.map((path, index) => "[Image " + (index + 1) + "] " + path)
  ].join("\n");
  const extraArgs = splitShellArgs(input.extraArgs ?? "");
  const model = input.model?.trim() ?? "";
  const permissionMode = input.permissionMode ?? "auto-approve";
  const cwd = input.cwd?.trim() || undefined;
  const streamJson = Boolean(input.streamJson);
  const sessionId = input.sessionId?.trim() || undefined;

  if (input.presetId === "custom") {
    const template = input.commandOverride?.trim() || input.binaryPath?.trim() || "";
    const parts = splitShellArgs(template);

    if (parts.length === 0) {
      throw new Error("Custom Local CLI requires a command template or binary path");
    }

    const hasPlaceholder = parts.some((part) => part.includes("{prompt}"));
    const expanded = parts.map((part) =>
      part.includes("{prompt}") ? part.replaceAll("{prompt}", prompt) : part
    );

    return {
      command: expanded[0],
      args: [...expanded.slice(1), ...extraArgs],
      stdin: hasPlaceholder ? null : `${prompt}\n`,
      ...(cwd ? { cwd } : {})
    };
  }

  const command =
    input.commandOverride?.trim() || input.binaryPath?.trim() || preset.binary;

  switch (preset.id) {
    case "claude": {
      const args = streamJson
        ? [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages"
          ]
        : ["-p", "--output-format", "text"];

      if (permissionMode === "auto-approve") {
        args.push("--dangerously-skip-permissions");
      }
      if (sessionId) {
        args.push("--resume", sessionId);
      }
      if (model) {
        args.push("--model", model);
      }
      args.push(...extraArgs);

      return {
        command,
        args,
        stdin: `${prompt}\n`,
        ...(cwd ? { cwd } : {})
      };
    }

    case "pi":
    case "dsh": {
      const args = preset.id === "pi" ? ["--print", "--no-session"] : ["headless"];
      if (preset.id === "dsh") {
        if (streamJson && !extraArgs.includes("--json")) args.push("--json");
        if (sessionId) args.push("--session-id", sessionId);
      }
      if (preset.id === "pi" && model) {
        args.push("--model", model);
      }
      if (preset.id === "dsh" && permissionMode === "auto-approve") {
        args.push("--permission-mode", "workspace-write", "--approval-policy", "never");
      }
      args.push(...extraArgs);
      if (preset.id === "dsh") {
        args.push("-");
      } else {
        args.push(...imageArgs);
      }
      return { command, args, stdin: `${prompt}\n`, ...(cwd ? { cwd } : {}) };
    }

    case "copilot": {
      const args = ["--silent"];
      if (permissionMode === "auto-approve") {
        args.push("--allow-all-tools");
      }
      if (model) {
        args.push("--model", model);
      }
      args.push(...extraArgs, "-p", prompt);
      return { command, args, stdin: null, ...(cwd ? { cwd } : {}) };
    }

    case "trae":
    case "codex": {
      const profile = preset.id === "codex" ? input.codexSandbox : undefined;
      const sandbox = profile === "danger-full-access" ? profile : "workspace-write";
      const permissionArgs = permissionMode === "auto-approve" ? [
        ...(sessionId && preset.supportsSessionResume
          ? ["-c", `sandbox_mode="${sandbox}"`]
          : ["--sandbox", sandbox]),
        "-c", 'approval_policy="never"',
        ...(profile && profile !== "danger-full-access"
          ? ["-c", `sandbox_workspace_write.network_access=${profile === "workspace-write-network"}`]
          : [])
      ] : [];
      if (sessionId && preset.supportsSessionResume) {
        const args = ["exec", "resume"];
        const resumeExtraArgs: string[] = [];
        for (let i = 0; i < extraArgs.length; i += 1) {
          const token = extraArgs[i]!;
          if (token === "--sandbox" && i + 1 < extraArgs.length) {
            resumeExtraArgs.push("-c", `sandbox_mode="${extraArgs[i + 1]!}"`);
            i += 1;
          } else if (token.startsWith("--sandbox=")) {
            resumeExtraArgs.push("-c", `sandbox_mode="${token.slice("--sandbox=".length)}"`);
          } else {
            resumeExtraArgs.push(token);
          }
        }

        if (streamJson) {
          args.push("--json");
        }
        args.push("--skip-git-repo-check");

        args.push(...permissionArgs);
        if (model) {
          args.push("-m", model);
        }
        args.push(...resumeExtraArgs, ...imageArgs, sessionId, "-");

        return {
          command,
          args,
          stdin: `${prompt}\n`,
          ...(cwd ? { cwd } : {})
        };
      }

      const args = ["exec", ...imageArgs];

      if (streamJson && preset.streamProtocol) {
        args.push("--json");
      }
      args.push("--skip-git-repo-check");

      args.push(...permissionArgs);
      if (cwd) {
        args.push("-C", cwd);
      }
      if (model) {
        args.push("-m", model);
      }
      args.push(...extraArgs, "-");

      return {
        command,
        args,
        stdin: `${prompt}\n`,
        ...(cwd ? { cwd } : {})
      };
    }

    case "opencode": {
      const args = ["run"];

      if (cwd) {
        args.push("--dir", cwd);
      }
      if (model) {
        args.push("-m", model);
      }
      args.push(...extraArgs, prompt, ...imageArgs);

      return {
        command,
        args,
        stdin: null,
        ...(cwd ? { cwd } : {})
      };
    }

    case "agy": {
      const args = ["--output-format", streamJson ? "stream-json" : "text"];
      if (sessionId) args.push("--conversation", sessionId);

      if (permissionMode === "auto-approve") {
        args.push("--dangerously-skip-permissions");
      }
      if (model) {
        args.push("--model", model);
      }
      args.push(...extraArgs, `-p=${prompt}`);

      return {
        command,
        args,
        stdin: null,
        ...(cwd ? { cwd } : {})
      };
    }

    case "gemini": {
      const args = ["-p", prompt];

      if (permissionMode === "auto-approve") {
        args.push("--yolo");
      }
      if (model) {
        args.push("-m", model);
      }
      args.push(...extraArgs);

      return {
        command,
        args,
        stdin: null,
        ...(cwd ? { cwd } : {})
      };
    }

    case "cursor": {
      const args = ["agent", "-p", prompt];

      if (permissionMode === "auto-approve") {
        args.push("--force");
      }
      args.push(...extraArgs);

      return {
        command,
        args,
        stdin: null,
        ...(cwd ? { cwd } : {})
      };
    }

    default: {
      throw new Error(`Unsupported Local CLI preset: ${preset.id}`);
    }
  }
}

export function splitShellArgs(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (const char of input.trim()) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }

    if (char === "\\") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current) {
        parts.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (quote) {
    throw new Error("Command arguments contain an unterminated quote");
  }

  if (escaping) {
    current += "\\";
  }

  if (current) {
    parts.push(current);
  }

  return parts;
}

function formatShellArg(token: string): string {
  if (!token) return '""';
  if (!/[\s"'\\]/.test(token)) return token;
  return `"${token.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function matchEffortConfigPair(pair: string): string | null {
  const match = /^model_reasoning_effort=["']?([a-z]+)["']?$/i.exec(pair.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

export function extractReasoningEffortFromArgs(
  rawExtraArgs?: string | null
): { effort?: ReasoningEffort; extraArgs: string } {
  const trimmed = rawExtraArgs?.trim() ?? "";
  if (!trimmed) {
    return { extraArgs: "" };
  }
  let tokens: string[];
  try {
    tokens = splitShellArgs(trimmed);
  } catch {
    return { extraArgs: trimmed };
  }

  let extracted: ReasoningEffort | undefined;
  let removed = false;
  const kept: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "--effort" && tokens[i + 1]) {
      const candidate = tokens[i + 1]!.trim().toLowerCase();
      if (isReasoningEffort(candidate)) {
        extracted = candidate;
        removed = true;
        i += 1;
        continue;
      }
    }
    if (token.startsWith("--effort=")) {
      const candidate = token.slice("--effort=".length).trim().replace(/^["']|["']$/g, "").toLowerCase();
      if (isReasoningEffort(candidate)) {
        extracted = candidate;
        removed = true;
        continue;
      }
    }
    if ((token === "-c" || token === "--config") && tokens[i + 1]) {
      const candidate = matchEffortConfigPair(tokens[i + 1]!);
      if (candidate && isReasoningEffort(candidate)) {
        extracted = candidate;
        removed = true;
        i += 1;
        continue;
      }
    }
    if (token.startsWith("-c=") || token.startsWith("--config=")) {
      const pair = token.slice(token.indexOf("=") + 1);
      const candidate = matchEffortConfigPair(pair);
      if (candidate && isReasoningEffort(candidate)) {
        extracted = candidate;
        removed = true;
        continue;
      }
    }
    kept.push(token);
  }

  return {
    ...(extracted ? { effort: extracted } : {}),
    extraArgs: removed ? kept.map(formatShellArg).join(" ") : trimmed
  };
}

export function stripReasoningEffortArgs(rawExtraArgs?: string | null): string {
  const trimmed = rawExtraArgs?.trim() ?? "";
  if (!trimmed) {
    return "";
  }
  let tokens: string[];
  try {
    tokens = splitShellArgs(trimmed);
  } catch {
    return trimmed;
  }

  let removed = false;
  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "--effort" && tokens[i + 1]) {
      removed = true;
      i += 1;
      continue;
    }
    if (token.startsWith("--effort=")) {
      removed = true;
      continue;
    }
    if ((token === "-c" || token === "--config") && tokens[i + 1] && matchEffortConfigPair(tokens[i + 1]!)) {
      removed = true;
      i += 1;
      continue;
    }
    if ((token.startsWith("-c=") || token.startsWith("--config=")) && matchEffortConfigPair(token.slice(token.indexOf("=") + 1))) {
      removed = true;
      continue;
    }
    kept.push(token);
  }

  return removed ? kept.map(formatShellArg).join(" ") : trimmed;
}
