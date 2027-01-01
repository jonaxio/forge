import { describe, expect, it, vi } from "vitest";
import {
  ensurePortAvailable,
  isForgeServerProcess,
  resolvePortConflictMode
} from "./port-guard.js";

describe("port-guard", () => {
  it.each([[18666, "--forge-bootstrap"], [19761, "--forge-daemon"]] as const)("protects the managed process on port %i even in auto mode", async (port, flag) => {
    const killProcess = vi.fn();
    const result = await ensurePortAvailable({
      port, mode: "auto", killProcess, errorLog: vi.fn(),
      isPortFree: async () => false,
      findOccupants: () => [{ pid: 42, command: "node", args: "node dist/index.js " + flag }]
    });
    expect(result.reason).toBe("bootstrap_protected");
    expect(killProcess).not.toHaveBeenCalled();
  });

  it("resolves port conflict mode from env and cli flags", () => {
    expect(resolvePortConflictMode({}, [])).toBe("prompt");
    expect(resolvePortConflictMode({ FORGE_AUTO_KILL_PORT: "1" }, [])).toBe("auto");
    expect(resolvePortConflictMode({}, ["--kill-port"])).toBe("auto");
    expect(resolvePortConflictMode({ FORGE_PORT_CONFLICT: "fail" }, [])).toBe("fail");
  });

  it("identifies stale Forge server processes", () => {
    expect(
      isForgeServerProcess({
        args: "node /repo/apps/forge/dist/index.js",
        command: "node",
        pid: 100
      })
    ).toBe(true);
    expect(
      isForgeServerProcess({
        args: "node /home/user/.local/npm-global/bin/forge start",
        command: "node",
        pid: 102
      })
    ).toBe(true);
    expect(
      isForgeServerProcess({
        args: "python3 -m http.server 8666",
        command: "python3",
        pid: 101
      })
    ).toBe(false);
  });

  it("prompts in interactive mode and kills occupant when confirmed", async () => {
    let freed = false;
    const killed: Array<[number, NodeJS.Signals | 0]> = [];
    const result = await ensurePortAvailable({
      findOccupants: () => [{ args: "node other-app.js", command: "node", pid: 4242 }],
      isInteractive: true,
      isPortFree: async () => freed,
      killProcess: (pid, signal) => {
        killed.push([pid, signal]);
        freed = true;
      },
      log: vi.fn(),
      mode: "prompt",
      port: 8666,
      promptConfirm: async () => true,
      sleep: async () => {}
    });

    expect(result).toEqual({ killedPids: [4242], ready: true });
    expect(killed).toEqual([[4242, "SIGTERM"]]);
  });

  it("does not kill occupant when user declines prompt", async () => {
    const killMock = vi.fn();
    const result = await ensurePortAvailable({
      findOccupants: () => [{ args: "node other-app.js", command: "node", pid: 4242 }],
      isInteractive: true,
      isPortFree: async () => false,
      killProcess: killMock,
      log: vi.fn(),
      mode: "prompt",
      port: 8666,
      promptConfirm: async () => false,
      sleep: async () => {}
    });

    expect(result.ready).toBe(false);
    expect(result.reason).toBe("user_declined");
    expect(killMock).not.toHaveBeenCalled();
  });

  it("auto-kills stale Forge process in non-interactive mode, but refuses unknown process", async () => {
    let freed = false;
    const forgeResult = await ensurePortAvailable({
      findOccupants: () => [
        { args: "node apps/forge/dist/index.js", command: "node", pid: 5001 }
      ],
      isInteractive: false,
      isPortFree: async () => freed,
      killProcess: () => {
        freed = true;
      },
      log: vi.fn(),
      mode: "prompt",
      port: 8666,
      sleep: async () => {}
    });
    expect(forgeResult.ready).toBe(true);

    const otherKill = vi.fn();
    const otherResult = await ensurePortAvailable({
      errorLog: vi.fn(),
      findOccupants: () => [
        { args: "postgres -p 8666", command: "postgres", pid: 5002 }
      ],
      isInteractive: false,
      isPortFree: async () => false,
      killProcess: otherKill,
      mode: "prompt",
      port: 8666,
      sleep: async () => {}
    });
    expect(otherResult.ready).toBe(false);
    expect(otherKill).not.toHaveBeenCalled();
  });

  it("refuses to auto-kill a busy Forge instance in non-interactive mode", async () => {
    const killProcess = vi.fn();
    const errorLog = vi.fn();
    const result = await ensurePortAvailable({
      checkBusyInstance: async () => true,
      errorLog,
      findOccupants: () => [
        { args: "node apps/forge/dist/index.js", command: "node", pid: 6001 }
      ],
      isInteractive: false,
      isPortFree: async () => false,
      killProcess,
      mode: "prompt",
      port: 8666,
      sleep: async () => {}
    });

    expect(result).toEqual({ killedPids: [], ready: false, reason: "instance_busy" });
    expect(killProcess).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("运行中的任务或定时巡检"));
  });

  it("defaults confirmation to No in interactive mode and warns when forcing auto mode on a busy Forge instance", async () => {
    const promptConfirm = vi.fn(async () => false);
    const killInteractive = vi.fn();
    const interactiveResult = await ensurePortAvailable({
      checkBusyInstance: async () => true,
      errorLog: vi.fn(),
      findOccupants: () => [
        { args: "node apps/forge/dist/index.js", command: "node", pid: 6002 }
      ],
      isInteractive: true,
      isPortFree: async () => false,
      killProcess: killInteractive,
      log: vi.fn(),
      mode: "prompt",
      port: 8666,
      promptConfirm,
      sleep: async () => {}
    });
    expect(interactiveResult.reason).toBe("user_declined");
    expect(promptConfirm).toHaveBeenCalledWith(expect.stringContaining("[y/N]"), false);
    expect(killInteractive).not.toHaveBeenCalled();

    let freed = false;
    const errorLog = vi.fn();
    const forcedResult = await ensurePortAvailable({
      checkBusyInstance: async () => true,
      errorLog,
      findOccupants: () => [
        { args: "node apps/forge/dist/index.js", command: "node", pid: 6003 }
      ],
      isInteractive: false,
      isPortFree: async () => freed,
      killProcess: () => {
        freed = true;
      },
      log: vi.fn(),
      mode: "auto",
      port: 8666,
      sleep: async () => {}
    });
    expect(forcedResult).toEqual({ killedPids: [6003], ready: true });
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("显式指定强制释放"));
  });
});
