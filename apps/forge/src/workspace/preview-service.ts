import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { buildVerifyCommandEnv } from "../execution/verify-runner.js";

function listening(port: number, host: string) {
  return new Promise<boolean>(resolve => {
    const client = createConnection({ port, host, timeout: 500 });
    const finish = (active: boolean) => { client.destroy(); resolve(active); };
    client.once("connect", () => finish(true));
    client.once("error", () => finish(false));
    client.once("timeout", () => finish(false));
  });
}

export async function startPreviewService(command: string, url: URL, cwd: string, signal?: AbortSignal) {
  const port = Number(url.port);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!port || port === 18666 || await listening(port, host)) throw new Error("Choose a free preview port.");
  if (process.platform === "win32") throw new Error("Start the preview server manually on Windows.");
  signal?.throwIfAborted();
  const data = await mkdtemp(join(tmpdir(), "forge-preview-"));
  const child = spawn("/bin/sh", ["-c", command], {
    cwd, detached: true, stdio: "ignore",
    env: { ...buildVerifyCommandEnv(), PORT: String(port), FORGE_AUTO_KILL_PORT: "0",
      FORGE_HOST: "127.0.0.1", FORGE_SQLITE_PATH: join(data, "preview.sqlite") }
  });
  let stopped = false;
  child.once("exit", () => { stopped = true; });
  child.once("error", () => { stopped = true; });
  const stop = async () => {
    try {
      if (!child.pid) return;
      process.kill(-child.pid, "SIGTERM");
      await delay(200);
      process.kill(-child.pid, "SIGKILL");
    } catch { /* Already exited. */ }
    finally { await rm(data, { force: true, recursive: true }); }
  };
  try {
    for (let i = 0; i < 100 && !stopped; i++) {
      await delay(150, undefined, { signal });
      if (!stopped && await listening(port, host)) return stop;
    }
    throw new Error("Preview server failed to start.");
  } catch (error) {
    await stop();
    throw error;
  }
}
