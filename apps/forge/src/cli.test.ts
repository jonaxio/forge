import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runForgeCommand } from "./cli.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { force: true, recursive: true })
    )
  );
});

async function createTempHome() {
  const directory = await mkdtemp(join(tmpdir(), "forge-cli-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("forge global CLI", () => {
  it("prints help and version without starting the server", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const startForeground = vi.fn();

    expect(
      await runForgeCommand(["--help"], {
        startForeground,
        stderr: (line) => stderr.push(line),
        stdout: (line) => stdout.push(line)
      })
    ).toBe(0);
    expect(stdout.join("\n")).toContain("forge [start]");
    expect(startForeground).not.toHaveBeenCalled();

    stdout.length = 0;
    expect(
      await runForgeCommand(["--version"], {
        startForeground,
        stderr: (line) => stderr.push(line),
        stdout: (line) => stdout.push(line)
      })
    ).toBe(0);
    expect(stdout[0]).toMatch(/^forge \d+\.\d+\.\d+/);
    expect(stderr).toEqual([]);
  });

  it("forwards port, host, sqlite, and kill-port options to foreground start", async () => {
    const startForeground = vi.fn(async () => undefined);
    const exitCode = await runForgeCommand(
      ["start", "--port", "19888", "--host", "0.0.0.0", "--sqlite", "/tmp/custom.sqlite", "--kill-port"],
      {
        env: {},
        startForeground,
        stderr: vi.fn(),
        stdout: vi.fn()
      }
    );

    expect(exitCode).toBe(0);
    expect(startForeground).toHaveBeenCalledWith(
      expect.objectContaining({
        FORGE_AUTO_KILL_PORT: "1",
        FORGE_HOST: "0.0.0.0",
        FORGE_SQLITE_PATH: "/tmp/custom.sqlite",
        PORT: "19888"
      })
    );
  });

  it("starts in background daemon mode and waits for health probe", async () => {
    const home = await createTempHome();
    let healthChecks = 0;
    const spawnDaemon = vi.fn(() => 43210);
    const stdout: string[] = [];

    const exitCode = await runForgeCommand(["--daemon", "--port", "28666"], {
      env: {},
      fetchImpl: (async () => {
        healthChecks += 1;
        if (healthChecks === 1) {
          throw new Error("ECONNREFUSED");
        }
        return new Response(JSON.stringify({ ok: true, service: "forge" }), {
          status: 200
        });
      }) as typeof fetch,
      home,
      sleep: async () => undefined,
      spawnDaemon,
      stderr: vi.fn(),
      stdout: (line) => stdout.push(line)
    });

    expect(exitCode).toBe(0);
    expect(spawnDaemon).toHaveBeenCalledTimes(1);
    expect(stdout.join("\n")).toContain("http://127.0.0.1:28666 (PID 43210)");
  });

  it("protects busy instances and managed daemons during forge stop", async () => {
    const home = await createTempHome();
    const killProcess = vi.fn();
    const stderr: string[] = [];

    const managedCode = await runForgeCommand(["stop", "--port", "18666"], {
      findOccupants: () => [
        { args: "node dist/index.js --forge-daemon", command: "node", pid: 99 }
      ],
      home,
      killProcess,
      stderr: (line) => stderr.push(line),
      stdout: vi.fn()
    });
    expect(managedCode).toBe(1);
    expect(stderr.at(-1)).toContain("./forge.sh stop");
    expect(killProcess).not.toHaveBeenCalled();

    const busyCode = await runForgeCommand(["stop", "--port", "28666"], {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ busy: true, port: 28666 }), {
          status: 200
        })) as typeof fetch,
      findOccupants: () => [
        { args: "node /usr/local/lib/node_modules/@jonaxliang/forge/dist/index.js", command: "node", pid: 777 }
      ],
      home,
      killProcess,
      stderr: (line) => stderr.push(line),
      stdout: vi.fn()
    });
    expect(busyCode).toBe(1);
    expect(stderr.at(-1)).toContain("active running Tasks");
    expect(killProcess).not.toHaveBeenCalled();

    let stopped = false;
    const idleCode = await runForgeCommand(["stop", "--port", "28666"], {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ busy: false, port: 28666 }), {
          status: 200
        })) as typeof fetch,
      findOccupants: () =>
        stopped
          ? []
          : [{ args: "node /usr/local/lib/node_modules/@jonaxliang/forge/dist/index.js", command: "node", pid: 777 }],
      home,
      killProcess: (pid, signal) => {
        killProcess(pid, signal);
        stopped = true;
      },
      sleep: async () => undefined,
      stderr: vi.fn(),
      stdout: vi.fn()
    });
    expect(idleCode).toBe(0);
    expect(killProcess).toHaveBeenCalledWith(777, "SIGTERM");
  });

  it("reads recent logs and reports doctor diagnostics for global node_modules installs", async () => {
    const home = await createTempHome();
    const fakeGlobalDist = join(home, "node_modules/@jonaxliang/forge/dist");
    await mkdir(join(fakeGlobalDist, "web"), { recursive: true });
    await writeFile(join(fakeGlobalDist, "web/index.html"), "<!doctype html>");
    const logDir = join(home, ".forge/logs/28666");
    await mkdir(logDir, { recursive: true });
    await writeFile(join(logDir, "server.log"), "line1\nline2\nline3\n");

    const logOutput: string[] = [];
    expect(
      await runForgeCommand(["logs", "--port", "28666", "--lines", "2"], {
        home,
        stderr: vi.fn(),
        stdout: (line) => logOutput.push(line)
      })
    ).toBe(0);
    expect(logOutput).toEqual([
      `==> ${join(logDir, "server.log")} <==`,
      "line2",
      "line3"
    ]);

    const doctorOutput: string[] = [];
    expect(
      await runForgeCommand(["doctor"], {
        currentDirectory: fakeGlobalDist,
        env: { PATH: "" },
        home,
        stderr: vi.fn(),
        stdout: (line) => doctorOutput.push(line)
      })
    ).toBe(0);
    expect(doctorOutput.join("\n")).toContain(
      `sqlite\t${join(home, ".forge", "forge.sqlite")}`
    );
  });
});
