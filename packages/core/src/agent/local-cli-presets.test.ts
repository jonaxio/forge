import { describe, expect, it } from "vitest";
import {
  buildLocalCliInvocation,
  codexAutomationSandboxes,
  defaultCodexAutomationSandbox,
  extractReasoningEffortFromArgs,
  getLocalCliPreset,
  localCliPresetIds,
  localCliPresets,
  stripReasoningEffortArgs,
  supportsReasoningEffort
} from "../index.js";

describe("local CLI presets", () => {
  it("limits the full-access default to Codex automation execution", () => {
    expect(codexAutomationSandboxes).toEqual(["danger-full-access", "workspace-write-network"]);
    expect(defaultCodexAutomationSandbox).toBe("danger-full-access");
    const input = { prompt: "inspect", codexSandbox: defaultCodexAutomationSandbox };
    expect(buildLocalCliInvocation({ presetId: "codex", permissionMode: "auto-approve", prompt: "edit" }).args)
      .toContain("workspace-write");
    const readOnly = buildLocalCliInvocation({
      ...input, presetId: "codex", permissionMode: "default", extraArgs: getLocalCliPreset("codex")?.readOnlyArgs
    });
    expect(readOnly.args).toContain("read-only");
    expect(readOnly.args).not.toContain("danger-full-access");
    expect(buildLocalCliInvocation({ ...input, presetId: "trae" }).args).toContain("workspace-write");
  });

  it("resumes only the named Antigravity conversation and restricts read-only runs via settings deny rules", () => {
    const readOnly = getLocalCliPreset("agy")?.readOnlyArgs;
    expect(readOnly).toContain("write_file(*)");
    expect(readOnly).toContain("command(*)");
    expect(buildLocalCliInvocation({ presetId: "agy", streamJson: true, sessionId: "specific",
      permissionMode: "default", prompt: "next" }).args).toEqual([
      "--output-format", "stream-json", "--conversation", "specific", "-p=next"
    ]);
    const readOnlyInvocation = buildLocalCliInvocation({
      presetId: "agy", streamJson: true, permissionMode: "default", extraArgs: readOnly, prompt: "review"
    });
    expect(readOnlyInvocation.args).toEqual([
      "--output-format", "stream-json", "--settings", '{"permissions":{"deny":["command(*)","write_file(*)"]}}', "-p=review"
    ]);
    expect(readOnlyInvocation.args).not.toContain("--dangerously-skip-permissions");
  });
  it("keeps the registry and public preset IDs in sync", () => {
    expect(localCliPresets.map(preset => preset.id).sort()).toEqual([...localCliPresetIds].sort());
  });

  it.each(localCliPresetIds.filter(id => id !== "claude"))(
    "passes both image files to %s without changing permissions", presetId => {
      const imagePaths = ["/tmp/folder one/one.png", "/tmp/two.jpeg"];
      const { args, stdin } = buildLocalCliInvocation({
        presetId, prompt: "Inspect", binaryPath: "tool", imagePaths, permissionMode: "default"
      });
      const prompt = stdin ?? args.join(" ");
      expect(prompt).toContain("Inspect");
      expect(args).not.toContain("--allow-all-tools");
      if (presetId === "trae" || presetId === "codex") {
        expect(args).toEqual(["exec", "--image", imagePaths[0], "--image", imagePaths[1], "--skip-git-repo-check", "-"]);
      } else if (presetId === "opencode") {
        expect(args.slice(-4)).toEqual(["--file", imagePaths[0], "--file", imagePaths[1]]);
      } else if (presetId === "pi") {
        expect(args.slice(-2)).toEqual(imagePaths.map(path => "@" + path));
      } else {
        imagePaths.forEach((path, i) => expect(prompt).toContain("[Image " + (i + 1) + "] " + path));
      }
    }
  );

  it.each([
    ["codex", "--sandbox", "read-only"],
    ["agy", "--settings", '{"permissions":{"deny":["command(*)","write_file(*)"]}}'],
    ["pi", "--tools", "read,grep,find,ls"],
    ["dsh", "--permission-mode", "read-only"],
    ["trae", "--sandbox", "read-only"],
    ["copilot", "--available-tools=view", "--allow-tool=read"]
  ] as const)("restricts %s for read-only tasks", (presetId, flag, value) => {
    const { args } = buildLocalCliInvocation({
      presetId, extraArgs: getLocalCliPreset(presetId)?.readOnlyArgs,
      permissionMode: "default", prompt: "inspect"
    });
    expect(args).toEqual(expect.arrayContaining([flag, value]));
    expect(args.join(" ")).not.toMatch(/workspace-write|allow-all-tools/);
    if (presetId === "codex") {
      expect(args).toEqual(expect.arrayContaining(["-c", "approval_policy=never"]));
    }
  });

  it.each([
    ["pi", ["--print", "--no-session", "--model", "test"]],
    ["trae", ["exec", "--skip-git-repo-check", "--sandbox", "workspace-write", "-c", 'approval_policy="never"', "-C", "/tmp", "-m", "test", "-"]],
    ["copilot", ["--silent", "--allow-all-tools", "--model", "test", "-p", "hello\nworld"]]
  ] as const)("runs %s in plain text mode", (presetId, args) => {
    const invocation = buildLocalCliInvocation({
      presetId, model: "test", prompt: "hello\nworld", cwd: "/tmp",
      streamJson: true, sessionId: "ignored", permissionMode: "auto-approve"
    });
    expect(invocation).toEqual({
      command: presetId === "trae" ? "traecli" : presetId,
      args, cwd: "/tmp", stdin: presetId === "copilot" ? null : "hello\nworld\n"
    });
  });

  it("requests dsh usage and resumes the selected session only when provided", () => {
    const input = { presetId: "dsh" as const, prompt: "task" };
    expect(buildLocalCliInvocation(input).args).toEqual(["headless", "--permission-mode", "workspace-write", "--approval-policy", "never", "-"]);
    expect(buildLocalCliInvocation({ ...input, streamJson: true, sessionId: "s", permissionMode: "default" }).args)
      .toEqual(["headless", "--json", "--session-id", "s", "-"]);
  });

  it.each(["dsh", "trae", "copilot"] as const)("respects default permissions for %s", (presetId) => {
    const { args } = buildLocalCliInvocation({
      presetId, permissionMode: "default", extraArgs: '--flag "a b"', prompt: "task"
    });
    expect(args).toContain("a b");
    expect(args.join(" ")).not.toMatch(/workspace-write|never|allow-all-tools/);
  });

  it("builds Claude Code headless stdin invocation", () => {
    const invocation = buildLocalCliInvocation({
      presetId: "claude",
      prompt: "Implement calculator",
      binaryPath: "/Users/me/.claude/local/claude",
      model: "claude-sonnet-4",
      permissionMode: "auto-approve",
      cwd: "/tmp/repo"
    });

    expect(invocation).toEqual({
      command: "/Users/me/.claude/local/claude",
      args: [
        "-p",
        "--output-format",
        "text",
        "--dangerously-skip-permissions",
        "--model",
        "claude-sonnet-4"
      ],
      stdin: "Implement calculator\n",
      cwd: "/tmp/repo"
    });
  });

  it("builds Codex exec stdin invocation with workspace and auto-approve sandbox flags", () => {
    const invocation = buildLocalCliInvocation({
      presetId: "codex",
      prompt: "Fix unit test",
      cwd: "/tmp/repo",
      permissionMode: "auto-approve"
    });

    expect(invocation.command).toBe("codex");
    expect(invocation.args).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "-c",
      'approval_policy="never"',
      "-C",
      "/tmp/repo",
      "-"
    ]);
    expect(invocation.stdin).toBe("Fix unit test\n");
  });

  it.each(["workspace-write", "workspace-write-network", "danger-full-access"] as const)(
    "applies an explicit Codex sandbox %s to both exec and resume", codexSandbox => {
      const sandbox = codexSandbox === "workspace-write-network" ? "workspace-write" : codexSandbox;
      for (const sessionId of [undefined, "thread"]) {
        const { args } = buildLocalCliInvocation({
          presetId: "codex", prompt: "check", permissionMode: "auto-approve", codexSandbox, sessionId
        });
        if (sessionId) expect(args).toContain(`sandbox_mode="${sandbox}"`);
        else expect(args.slice(2, 4)).toEqual(["--sandbox", sandbox]);
        expect(args).toContain('approval_policy="never"');
        expect(args.filter(arg => arg.includes("sandbox_workspace_write"))).toEqual(
          sandbox === "workspace-write" ? [`sandbox_workspace_write.network_access=${codexSandbox === "workspace-write-network"}`] : []
        );
      }
    }
  );

  it("binds the Antigravity prompt to -p after all options", () => {
    const prompt = "--example 'hello world'\n第二行";
    const invocation = buildLocalCliInvocation({
      presetId: "agy",
      prompt,
      model: "test-model",
      permissionMode: "auto-approve",
      extraArgs: "--effort low"
    });

    expect(invocation.args).toEqual([
      "--output-format", "text", "--dangerously-skip-permissions",
      "--model", "test-model", "--effort", "low", `-p=${prompt}`
    ]);
    expect(invocation.stdin).toBeNull();
  });

  it("builds custom CLI invocation with {prompt} placeholder or stdin fallback", () => {
    const withPlaceholder = buildLocalCliInvocation({
      presetId: "custom",
      commandOverride: 'my-agent run --task "{prompt}"',
      prompt: "Hello world"
    });
    expect(withPlaceholder.command).toBe("my-agent");
    expect(withPlaceholder.args).toEqual(["run", "--task", "Hello world"]);
    expect(withPlaceholder.stdin).toBeNull();

    const withStdin = buildLocalCliInvocation({
      presetId: "custom",
      commandOverride: "my-agent exec",
      prompt: "Hello world"
    });
    expect(withStdin.command).toBe("my-agent");
    expect(withStdin.args).toEqual(["exec"]);
    expect(withStdin.stdin).toBe("Hello world\n");
  });

  it("finds known presets case-insensitively", () => {
    expect(getLocalCliPreset("CLAUDE")?.id).toBe("claude");
    expect(getLocalCliPreset("agy")?.id).toBe("agy");
    expect(getLocalCliPreset("unknown")).toBeNull();
  });

  it("builds Claude and Codex streaming and native resume invocations", () => {
    const claudeResume = buildLocalCliInvocation({
      presetId: "claude",
      prompt: "Add unit tests",
      permissionMode: "auto-approve",
      streamJson: true,
      sessionId: "sess_claude_123"
    });
    expect(claudeResume.args).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--dangerously-skip-permissions",
      "--resume",
      "sess_claude_123"
    ]);

    const codexStream = buildLocalCliInvocation({
      presetId: "codex",
      prompt: "Fix bug",
      cwd: "/tmp/repo",
      permissionMode: "auto-approve",
      streamJson: true
    });
    expect(codexStream.args).toContain("--json");
    expect(codexStream.args[0]).toBe("exec");

    const codexResume = buildLocalCliInvocation({
      presetId: "codex",
      prompt: "Now add tests",
      cwd: "/tmp/repo",
      permissionMode: "auto-approve",
      streamJson: true,
      sessionId: "019a-codex-thread"
    });
    expect(codexResume.args.slice(0, 4)).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check"
    ]);
    expect(codexResume.args.slice(-2)).toEqual(["019a-codex-thread", "-"]);

    const codexReadOnlyResume = buildLocalCliInvocation({
      presetId: "codex",
      prompt: "Summarize completed patrol progress",
      permissionMode: "default",
      extraArgs: '--sandbox read-only -c approval_policy="never" --web-search live',
      streamJson: true,
      sessionId: "019a-codex-thread"
    });
    expect(codexReadOnlyResume.args).not.toContain("--sandbox");
    expect(codexReadOnlyResume.args).toContain('sandbox_mode="read-only"');
    expect(codexReadOnlyResume.args).toContain("--web-search");
  });

  it("extracts and strips reasoning effort flags from CLI extraArgs cleanly", () => {
    expect(extractReasoningEffortFromArgs("-c model_reasoning_effort=high")).toEqual({
      effort: "high",
      extraArgs: ""
    });
    expect(extractReasoningEffortFromArgs('--verbose --effort medium --tag "a b"')).toEqual({
      effort: "medium",
      extraArgs: '--verbose --tag "a b"'
    });
    expect(extractReasoningEffortFromArgs("-c 'approval_policy=\"never\"'")).toEqual({
      extraArgs: "-c 'approval_policy=\"never\"'"
    });
    expect(stripReasoningEffortArgs("-c model_reasoning_effort=xhigh --effort low --verbose")).toBe(
      "--verbose"
    );
    expect(supportsReasoningEffort({ executorType: "local-cli", localCliPreset: "trae" })).toBe(true);
    expect(supportsReasoningEffort({ executorType: "local-cli", localCliPreset: "opencode" })).toBe(false);
    expect(supportsReasoningEffort({ executorType: "model-api", modelProvider: "openai" })).toBe(true);
    expect(supportsReasoningEffort({ executorType: "model-api", modelProvider: "deepseek" })).toBe(false);
  });
});
