import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TaskExecution } from "@forge/db";
import type { Page } from "playwright";
import { startPreviewService } from "./preview-service.js";

export function browserSteps(source: string) {
  const lines = source.trim().split("\n").map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 12 || source.length > 3000) throw new Error("Expected 1–12 browser steps");
  const steps = lines.map(line => {
    const match = /^(click|visible|hidden|text):\s*(.*)$/.exec(line);
    const selector = match ? match[2].trim() : line;
    if (!selector) throw new Error("Missing browser step target");
    return { action: match?.[1] ?? "visible", selector, line };
  });
  if (steps.at(-1)?.action === "click") throw new Error("End with a browser assertion");
  return steps;
}

async function checkPage(page: Page, source: string, device: string, log: string[], errors: string[]) {
  for (const { action, selector, line } of browserSteps(source)) {
    const target = action === "text" ? page.getByText(selector, { exact: true }) : page.locator(selector);
    try {
      if (action === "click") await target.click({ timeout: 4000 });
      else await target.first().waitFor({ state: action === "hidden" ? "hidden" : "visible", timeout: 4000 });
      log.push(device + " ✓ " + line);
    } catch {
      errors.push(device + " ✕ " + line);
      break;
    }
  }
}

export const previewDir = join(homedir(), ".forge", "previews");

export async function recheckPreview(execution: TaskExecution) {
  if (!execution.previewUrl) return { preview: undefined, results: [] };
  const start = Date.now();
  const preview = await capturePreview(execution, "after");
  const passed = preview?.checked;
  return { preview, results: passed === undefined ? [] : [{
    command: "Browser", passed, exitCode: passed ? 0 : 1, durationMs: Date.now() - start,
    stdout: preview?.steps?.join("\n") ?? "", stderr: preview?.errors.filter(line => line.startsWith("after · ")).join("\n") ?? ""
  }] };
}

export function isLocalPreview(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      !url.username && !url.password;
  } catch { return false; }
}

export async function capturePreview(execution: TaskExecution, phase: "before" | "after", signal?: AbortSignal) {
  const url = execution.previewUrl;
  if (!url || !isLocalPreview(url)) return;
  const preview: NonNullable<TaskExecution["preview"]> = {
    before: phase === "after" ? execution.preview?.before : undefined,
    errors: phase === "after" ? execution.preview?.errors.filter(line => line.startsWith("before · ")) ?? [] : [],
    steps: []
  };
  const id = randomUUID();
  const errors: string[] = [];
  const readOnly = execution.strategy === "analysis" || execution.strategy === "plan";
  let stop: (() => Promise<void>) | undefined;
  try {
    if (execution.previewCommand) {
      if (readOnly || !execution.workspace) throw new Error("Preview command requires an isolated write task.");
      stop = await startPreviewService(execution.previewCommand, new URL(url), execution.workspace.path, signal);
    }
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ timeout: 10000 });
    const abort = () => { void browser.close().catch(() => undefined); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      await mkdir(previewDir, { recursive: true, mode: 0o700 });
      for (const [device, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844]] as const) {
        const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block" });
        const origin = new URL(url).origin;
        const context = page.context();
        await context.route("**/*", route => new URL(route.request().url()).origin === origin
          ? route.continue() : route.abort());
        const record = (message: string) => {
          if (errors.length < 10) errors.push(device + " · " + message.slice(0, 400));
        };
        page.on("pageerror", e => record(e.message));
        page.on("console", m => { if (m.type() === "error") record(m.text()); });
        page.on("response", res => {
          if (res.status() >= 400) record("HTTP " + res.status() + " " + new URL(res.url()).pathname);
        });
        page.on("requestfailed", req => {
          if (new URL(req.url()).origin === origin && !req.failure()?.errorText.includes("ABORTED")) {
            record("Request failed " + new URL(req.url()).pathname);
          }
        });
        await page.goto(url, { waitUntil: "load", timeout: 12000 });
        if (execution.previewSelector && phase === "after") {
          if (readOnly && browserSteps(execution.previewSelector).some(step => step.action === "click")) {
            throw new Error("Click steps require a write task.");
          }
          await checkPage(page, execution.previewSelector, device, preview.steps!, errors);
          if (new URL(page.url()).origin !== origin) record("Unexpected navigation");
        }
        // SSE connections stay open, so wait for the rendered UI rather than network idle.
        await page.evaluate(() => new Promise<void>(resolve => {
          let timer: number;
          const finish = () => {
            observer.disconnect();
            window.clearTimeout(timer);
            resolve();
          };
          const settle = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(finish, 450);
          };
          const observer = new MutationObserver(settle);
          observer.observe(document.body, { childList: true, characterData: true, subtree: true });
          window.setTimeout(finish, 3500);
          void document.fonts.ready.then(settle);
        }));
        const image = await page.screenshot({ type: "jpeg", quality: 86, animations: "disabled", timeout: 6000 });
        await writeFile(join(previewDir, id + "-" + device + ".jpg"), image, { mode: 0o600 });
        await context.close();
      }
      preview[phase] = id;
    } finally {
      signal?.removeEventListener("abort", abort);
      await browser.close();
    }
  } catch (e) {
    errors.push(String(e).split("\n")[0] ?? "Capture failed");
  } finally { await stop?.(); }
  preview.errors.push(...errors.slice(0, 10).map(message => phase + " · " + message.slice(0, 400)));
  if (phase === "after" && (execution.previewSelector || execution.previewCommand)) {
    preview.checked = !!preview.after && !errors.length;
  }
  return preview;
}
