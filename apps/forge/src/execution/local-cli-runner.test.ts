import { localCliPresetIds } from "@forge/core";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createLocalCliDetector,
  detectInstalledLocalClis,
  executeLocalCliPrompt,
  isServerShutdownInterruption,
  terminateActiveLocalCliProcesses
} from "./local-cli-runner.js";
import { runVerifyCommands } from "./verify-runner.js";

describe("local-cli-runner", () => {
  it("passes the selected sandbox to the Codex process", async ({ onTestFinished }) => {
    const cwd = await mkdtemp(join(tmpdir(), "forge-test-workspace-"));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const binaryPath = join(cwd, "codex");
    await writeFile(binaryPath, '#!/bin/sh\nread -r prompt\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const result = await executeLocalCliPrompt({
      cwd, binaryPath, presetId: "codex", prompt: "check", permissionMode: "auto-approve",
      codexSandbox: "danger-full-access"
    });
    expect(result.stdout).toContain("--sandbox\ndanger-full-access");
    expect(result.stdout).not.toContain("workspace-write");
  });

  it.for([
    ["missing final", "echo '{\"type\":\"thinking\",\"text\":\"hidden\"}'", "final response"],
    ["started session", "echo '{\"type\":\"status\",\"phase\":\"step_start\"}'\necho 'unknown session' >&2\nexit 1", "dsh execution failed"],
    ["unknown session", "echo 'unknown session' >&2\nexit 1", "Session not found"],
    ["absent session", "echo 'session \"s\" does not exist; omit --session-id to start a new Session' >&2\nexit 1", "Session not found"],
    ["final result", "echo '{\"type\":\"final\",\"sessionId\":\"s\",\"text\":\"done\"}'", ""]
  ] as const)("handles dsh %s without exposing raw events", async ([, body, error], { onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "forge-dsh-test-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const binaryPath = join(root, "dsh");
    await writeFile(binaryPath, "#!/bin/sh\nread -r prompt\n" + body, { mode: 0o755 });
    const result = executeLocalCliPrompt({ presetId: "dsh", binaryPath, streamJson: true,
      cwd: root, sessionId: "s", prompt: "next" });
    if (error) await expect(result).rejects.toThrow(error);
    else await expect(result).resolves.toMatchObject({ stdout: "done", sessionId: "s" });
  });
  it("uses the dsh credential service for planning and execution without renaming resumed sessions", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "forge-dsh-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const binaryPath = join(root, "dsh");
    await writeFile(binaryPath, `#!/bin/sh
set -eu
test "$1" = headless
test "$2" = --patch
grep -q 'id: credentials' "$3"
grep -q 'disabled: false' "$3"
test -f "$(dirname "$3")/session-title.mjs"
read -r prompt
test "$prompt" = "hello"
if [ "$4" = --json ]; then
  test -z "$FORGE_DSH_SESSION_TITLE"
  echo '{"type":"final","sessionId":"s","text":"continued"}'
else
  echo "$FORGE_DSH_SESSION_TITLE"
fi
`, { mode: 0o755 });
    const input = { binaryPath, presetId: "dsh" as const, cwd: root, prompt: "hello", sessionTitle: "拆解\n测试" };
    const plan = await executeLocalCliPrompt(input);
    expect(plan.stdout.trim()).toBe("Forge · 拆解 测试");
    expect(plan.args.join(" ")).not.toContain("测试");
    await expect(executeLocalCliPrompt({ ...input, streamJson: true, sessionId: "s" }))
      .resolves.toMatchObject({ stdout: "continued" });
  });

  it.each(localCliPresetIds)("delivers both images to the %s process in order and removes files", async (presetId) => {
    const root = await mkdtemp(join(tmpdir(), "forge-image-test-"));
    const binaryPath = join(root, "mock");
    try {
      await writeFile(binaryPath, [
        "#!/usr/bin/env node",
        "const fs = require('node:fs');",
        "const args = process.argv.slice(2);",
        "const stdin = fs.readFileSync(0, 'utf8');",
        "const files = args.flatMap((arg, i) => ['--file','--image'].includes(arg) ? [args[i+1]] : arg.startsWith('@') ? [arg.slice(1)] : []);",
        "for (const match of [stdin, ...args].join('\\n').matchAll(/^\\[Image \\d+\\] (.+)$/gm)) files.push(match[1]);",
        "const images = args.includes('--input-format') ? JSON.parse(stdin).message.content.filter(c => c.type === 'image').map(c => c.source.data) : files.map(f => fs.readFileSync(f,'base64'));",
        "console.log(JSON.stringify({files, images}));"
      ].join("\n"), { mode: 0o755 });
      const images = [{ mediaType: "image/png", data: "AQID" }, { mediaType: "image/jpeg", data: "BAUG" }];
      const result = await executeLocalCliPrompt({ binaryPath, presetId, prompt: "Compare", images, permissionMode: "default" });
      const output = JSON.parse(result.stdout);
      expect(output.images).toEqual(images.map(image => image.data));
      for (const file of output.files) await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses the native image protocols for Codex, Claude and TRAE", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-cli-image-"));
    const binaryPath = join(root, "mock");
    try {
      await writeFile(binaryPath, [
        "#!/usr/bin/env node",
        "const fs = require('node:fs');",
        "const args = process.argv.slice(2);",
        "const stdin = fs.readFileSync(0, 'utf8');",
        "const file = args.includes('--image') && args[args.indexOf('--image')+1];",
        "console.log(JSON.stringify({args, stdin, file, data: file && fs.readFileSync(file,'base64')}));"
      ].join("\n"), { mode: 0o755 });
      const input = { binaryPath, prompt: "Check", sessionId: "session", images: [{ mediaType: "image/png", data: "AQID" }] };
      const codex = JSON.parse((await executeLocalCliPrompt({ ...input, presetId: "codex" })).stdout);
      expect(codex.args.slice(-4)).toEqual(["--image", codex.file, "session", "-"]);
      expect(codex.data).toBe("AQID");
      await expect(readFile(codex.file)).rejects.toMatchObject({ code: "ENOENT" });
      const claude = JSON.parse((await executeLocalCliPrompt({ ...input, presetId: "claude" })).stdout);
      expect(claude.args).toContain("--input-format");
      expect(JSON.parse(claude.stdin).message.content[0].source).toEqual({
        type: "base64", data: "AQID", media_type: "image/png"
      });
      const trae = JSON.parse((await executeLocalCliPrompt({ ...input, presetId: "trae" })).stdout);
      expect(trae.args.slice(0, 4)).toEqual(["exec", "--image", trae.file, "--skip-git-repo-check"]);
      expect(trae.data).toBe("AQID");
      expect(trae.stdin).toBe("Check\n");
      await expect(readFile(trae.file)).rejects.toMatchObject({ code: "ENOENT" });
      const custom = JSON.parse((await executeLocalCliPrompt({ ...input, presetId: "custom" })).stdout);
      expect(custom.stdin).toContain("Check\n");
      expect(custom.stdin).toMatch(/\[Image 1\] .*0\.png/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("skips directories and caches only successful version probes until rescan", async () => {
    const home = await mkdtemp(join(tmpdir(), "forge-probe-"));
    try {
      const detect = createLocalCliDetector({ HOME: home, PATH: home });
      const bin = join(home, ".local/bin");
      await mkdir(join(bin, "pi"), { recursive: true });
      const options = { presetId: "pi" } as const;
      expect(await detect(options)).toMatchObject([{ id: "pi", installed: false }]);
      const pi = join(home, "pi");
      await writeFile(pi, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      expect(await detect(options)).toMatchObject([{ versionIssue: "exit" }]);
      await writeFile(pi, '#!/bin/sh\necho probe >> "$HOME/log"\necho v1\n');
      expect(await detect({ ...options, includeVersion: false })).toMatchObject([{ version: null }]);
      await Promise.all([detect(options), detect(options)]);
      expect(await detect(options)).toMatchObject([{ version: "v1", resolvedPath: pi }]);
      await detect({ ...options, refresh: true });
      expect(await readFile(join(home, "log"), "utf8")).toBe("probe\nprobe\n");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("runs Pi with its sibling Node when NVM is absent from PATH", async () => {
    const home = await mkdtemp(join(tmpdir(), "forge-pi-"));
    try {
      const env = { HOME: home, PATH: "/usr/bin:/bin" };
      const bin = join(home, ".nvm/versions/node/v22.22.0/bin");
      await mkdir(bin, { recursive: true });
      await symlink(process.execPath, join(bin, "node"));
      const pi = join(bin, "pi");
      await writeFile(pi, [
        "#!/usr/bin/env node",
        "if (process.argv.includes('--version')) console.log('0.81.1');",
        "else process.stdin.pipe(process.stdout);"
      ].join("\n"), { mode: 0o755 });
      const clis = await detectInstalledLocalClis({ env });
      expect(clis.find(cli => cli.id === "pi")).toMatchObject({
        installed: true, resolvedPath: pi, version: "0.81.1"
      });
      const result = await executeLocalCliPrompt({ env, presetId: "pi", prompt: "test" });
      expect(result.stdout.trim()).toBe("test");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("detects and executes TRAE via a PATH alias", async () => {
    const home = await mkdtemp(join(tmpdir(), "forge-trae-"));
    try {
      const env = { HOME: home, PATH: home };
      const alias = join(home, "traex");
      await writeFile(alias, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "traecli 1"; else /bin/cat; fi\n', { mode: 0o755 });
      const clis = await detectInstalledLocalClis({ env });
      expect(clis.filter(cli => cli.id === "trae")).toMatchObject([
        { installed: true, resolvedPath: alias, version: "traecli 1" }
      ]);
      const result = await executeLocalCliPrompt({ env, presetId: "trae", prompt: "test" });
      expect(result.command).toBe(alias);
      expect(result.stdout.trim()).toBe("test");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("lists all built-in CLI presets including custom", async () => {
    const clis = await detectInstalledLocalClis({ includeVersion: false });
    const ids = clis.map((cli) => cli.id);

    expect(ids).toEqual([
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
    ]);
  });

  it("executes a custom local CLI prompt via stdin and returns stdout", async () => {
    const result = await executeLocalCliPrompt({
      presetId: "custom",
      commandOverride: `${process.execPath} -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write('ECHO:'+d.trim()))"`,
      prompt: "hello forge"
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("ECHO:hello forge");
  });

  it("streams incremental progress callbacks while local CLI process runs", async () => {
    const snapshots: string[] = [];
    const result = await executeLocalCliPrompt({
      presetId: "custom",
      commandOverride: `${process.execPath} -e "process.stdout.write('part1 '); setTimeout(() => process.stdout.write('part2'), 40)"`,
      prompt: "stream test",
      onProgress: (snapshot) => {
        snapshots.push(snapshot.output);
      }
    });

    expect(result.stdout).toBe("part1 part2");
    expect(snapshots.length).toBeGreaterThanOrEqual(2);
    expect(snapshots[0]).toContain("part1");
  });

  it("marks active local CLI runs terminated during server shutdown as shutdown interruptions", async () => {
    const running = executeLocalCliPrompt({
      presetId: "custom",
      commandOverride: `${process.execPath} -e "process.stdout.write('ready '); setTimeout(() => {}, 10000)"`,
      prompt: "long work",
      timeoutMs: 10000,
      onProgress: (snapshot) => {
        if (snapshot.output.includes("ready")) {
          terminateActiveLocalCliProcesses();
        }
      }
    });

    const caught = await running.catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Server stopped during execution.");
    expect(isServerShutdownInterruption(caught)).toBe(true);
  });

  it("enforces timeout guardrails on runaway local CLI processes", async () => {
    await expect(
      executeLocalCliPrompt({
        presetId: "custom",
        commandOverride: `${process.execPath} -e "setTimeout(() => {}, 10000)"`,
        prompt: "hang",
        timeoutMs: 120
      })
    ).rejects.toThrow(/timed out/i);
  });

  it("refreshes idleTimeoutMs while active progress streams and stops once stalled", async () => {
    const active = await executeLocalCliPrompt({
      presetId: "custom",
      commandOverride: `${process.execPath} -e "let n=0; const t=setInterval(()=>{n+=1; process.stdout.write('step-'+n+' '); if(n>=4) clearInterval(t);}, 50)"`,
      prompt: "long active work",
      timeoutMs: 0,
      idleTimeoutMs: 130
    });
    expect(active.stdout).toContain("step-4");

    await expect(
      executeLocalCliPrompt({
        presetId: "custom",
        commandOverride: `${process.execPath} -e "process.stdout.write('boot '); setTimeout(() => {}, 10000)"`,
        prompt: "stall after boot",
        timeoutMs: 0,
        idleTimeoutMs: 100
      })
    ).rejects.toMatchObject({
      message: expect.stringMatching(/timed out after .* without progress/i),
      timeoutKind: "idle"
    });
  });

  it.skipIf(process.platform !== "linux")(
    "extends idleTimeoutMs when the child process group is actively consuming CPU during a silent command",
    async () => {
      const result = await executeLocalCliPrompt({
        presetId: "custom",
        commandOverride: `${process.execPath} -e "const end=Date.now()+260; let x=0; while(Date.now()<end){x=(x+1)%1000003;} process.stdout.write('cpu-ok:'+x);"`,
        prompt: "silent cpu work",
        timeoutMs: 0,
        idleTimeoutMs: 150
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/^cpu-ok:\d+$/);
    }
  );
});

describe("verify-runner", () => {
  it("runs deterministic shell commands and records pass/fail results", async () => {
    const results = await runVerifyCommands({
      commands: ["echo verify-ok", "exit 2"]
    });

    expect(results).toHaveLength(2);
    expect(results[0].passed).toBe(true);
    expect(results[0].stdout.trim()).toBe("verify-ok");
    expect(results[1].passed).toBe(false);
    expect(results[1].exitCode).toBe(2);
  });
});
