import type { Hono } from "hono";
import { diagnostic, recordFailure } from "../shared/diagnostics.js";
import type { Services } from "./services.js";
import { recoverInterruptedTasks } from "../orchestration/recovery.js";
import type { TriggerScheduler } from "../integrations/triggers.js";
import type { createAutomations } from "../orchestration/automations.js";
import { terminateActiveLocalCliProcesses } from "../execution/local-cli-runner.js";
import { cleanupOrphanWorktrees } from "../workspace/task-workspace.js";

export function registerInstanceRoutes(api: Hono, { coordinator, tasks }: Services) {
  if (coordinator) {
    api.get("/instance", c => {
      const schedulerOwner = coordinator.owner("scheduler");
      const outdatedPeers = coordinator.buildTime > 0
        ? coordinator.peers()
            .filter(peer =>
              peer.buildTime < coordinator.buildTime &&
              (!coordinator.codeRevision || peer.codeRevision !== coordinator.codeRevision)
            )
            .map(peer => ({
              port: peer.port,
              revision: peer.codeRevision || null,
              legacySchedulerRisk: peer.buildTime === 0
            }))
        : [];
      return c.json({
        port: coordinator.port,
        busy: coordinator.busy(),
        revision: coordinator.codeRevision || null,
        schedulerPort: schedulerOwner?.port ?? null,
        outdatedPeers
      });
    });
    api.use("/tasks/:instanceTask/*", async (c, next) => {
      if (c.req.method === "GET" || c.req.path.endsWith("/workflow-runs")) return next();
      const id = c.req.param("instanceTask");
      const key = "task:" + id;
      if (!coordinator.enter(key)) {
        return c.json({ error: "Task in use on port " + (coordinator.owner(key)?.port ?? coordinator.port) }, 409);
      }
      try {
        await next();
      } finally {
        coordinator.leave(key, (await tasks.getTask(id))?.status === "running");
      }
    });
    api.use("/requirements/:instanceRequirement/*", async (c, next) => {
      if (c.req.method === "GET") return next();
      const id = c.req.param("instanceRequirement");
      const key = "requirement:" + id;
      if (coordinator.owner("planning:" + id) || !coordinator.enter(key)) {
        return c.json({ error: "Requirement is already in use" }, 409);
      }
      try { await next(); } finally { coordinator.leave(key); }
    });
  }
}

export function instanceLifecycle(
  services: Services, recoverWorkflows: () => Promise<void>,
  scheduler: TriggerScheduler, automations: ReturnType<typeof createAutomations>, scheduled: boolean
) {
  const { coordinator, tasks, workflowRuns, realtimeEvents } = services;
  const timers: NodeJS.Timeout[] = [];
  async function recover() {
    diagnostic("recovery.start");
    if (!process.env.VITEST) {
      void cleanupOrphanWorktrees().catch(() => undefined);
    }
    if (coordinator) await recoverInterruptedTasks(tasks, workflowRuns, coordinator);
    await recoverWorkflows();
    if (scheduled) {
      const claimed: string[] = [];
      try {
        services.automations.recover(id => {
          if (!coordinator) return true;
          const key = "automation:" + id;
          if (!coordinator.claim(key)) return false;
          claimed.push(key);
          return true;
        });
      } finally {
        for (const key of claimed) coordinator?.release(key);
      }
      automations.tick();
    }
    diagnostic("recovery.finish");
  }
  async function initialize() {
    coordinator?.heartbeat();
    let leader = !coordinator || coordinator.claimScheduler();
    if (leader) await recover();
    if (coordinator) {
      let recovering = false;
      let pending = false;
      timers.push(setInterval(() => {
        try {
          const { changed, departed } = coordinator.heartbeat();
          if (changed) realtimeEvents.publish({ type: "instance.changed" });
          const nowLeader = coordinator.claimScheduler();
          const becameLeader = !leader && nowLeader;
          leader = nowLeader;
          pending ||= departed || becameLeader;
          if (recovering || !leader || !pending) return;
          pending = false;
          recovering = true;
          void recover().catch(error => {
            pending = true;
            recordFailure("recovery.failed", error);
            console.error("Instance recovery failed", error);
          })
            .finally(() => { recovering = false; });
        } catch (error) {
          recordFailure("heartbeat.failed", error);
          console.error("Instance heartbeat failed", error);
        }
      }, 1000).unref());
    }
    if (scheduled) {
      const refreshCatalog = async () => {
        if (await services.modelCatalog.refresh(leader)) realtimeEvents.publish({ type: "workspace.updated" });
      };
      void refreshCatalog();
      timers.push(setInterval(refreshCatalog, 3_600_000).unref());
      if (!process.env.VITEST) {
        // Warm slow local CLI version and quota caches asynchronously after boot.
        void services.detectLocalClis().catch(() => undefined);
        void services.readLocalCliQuotas().catch(() => undefined);
      }
      timers.push(setInterval(() => {
        if (coordinator) {
          leader = coordinator.claimScheduler();
        }
        if (!leader) return;
        void scheduler.runDueCronTriggers();
        automations.tick();
      }, 30000).unref());
    }
  }
  let recovery: Promise<void> | undefined;
  return {
    recoverWorkflows: () => recovery ??= initialize(),
    closeInstances() {
      for (const timer of timers) clearInterval(timer);
      terminateActiveLocalCliProcesses();
      coordinator?.close();
    }
  };
}
