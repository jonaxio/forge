import type Database from "better-sqlite3";
import { and, count, desc, eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { initializeSqliteSchema, migrateAutomationPermissions } from "../migrations/sqlite.js";
import { automationFindings, automations, automationRuns, automationSequences } from "../schema/index.js";
import type {
  Automation,
  AutomationFindingState,
  AutomationFindingStatus,
  AutomationRun,
  NodeRunTraceItem
} from "../contracts.js";

function extractTraceUsage(trace?: NodeRunTraceItem[]): NodeRunTraceItem["usage"] | undefined {
  if (!trace?.length) return undefined;
  let total = 0;
  let cachedInputTokens = 0;
  let hasCached = false;
  let costUsd = 0;
  let hasCost = false;
  let model: string | undefined;
  let hasUsage = false;
  for (const item of trace) {
    if (!item.usage) continue;
    hasUsage = true;
    total += item.usage.total ?? 0;
    if (typeof item.usage.cachedInputTokens === "number") {
      cachedInputTokens += item.usage.cachedInputTokens;
      hasCached = true;
    }
    if (typeof item.usage.costUsd === "number") {
      costUsd += item.usage.costUsd;
      hasCost = true;
    }
    if (item.usage.model?.trim()) {
      model = item.usage.model.trim();
    }
  }
  if (!hasUsage) return undefined;
  return {
    total,
    ...(hasCached ? { cachedInputTokens } : {}),
    ...(model ? { model } : {}),
    ...(hasCost ? { costUsd } : {})
  };
}

function summarizeRun(run: AutomationRun): AutomationRun {
  const { trace, steps, ...restResult } = run.result;
  const usage = restResult.usage ?? extractTraceUsage(trace);
  const summarizedSteps = steps?.map(({ trace: stepTrace, ...restStep }) => ({
    ...restStep,
    traceCount: restStep.traceCount ?? stepTrace?.length ?? 0,
    usage: restStep.usage ?? extractTraceUsage(stepTrace)
  }));
  return {
    ...run,
    result: {
      ...restResult,
      traceCount: restResult.traceCount ?? trace?.length ?? 0,
      ...(usage ? { usage } : {}),
      ...(summarizedSteps ? { steps: summarizedSteps } : {})
    }
  };
}

export function createAutomationRepository(sqlite: Database.Database) {
  const db = drizzle(sqlite);
  initializeSqliteSchema(db, sqlite);
  migrateAutomationPermissions(db);
  const running = eq(automationRuns.status, "running");
  function nextId(kind: "automation" | "run") {
    const table = kind === "automation" ? automations : automationRuns;
    for (;;) {
      const { lastId } = db.insert(automationSequences).values({ kind, lastId: 1 })
        .onConflictDoUpdate({
          target: automationSequences.kind,
          set: { lastId: sql`${automationSequences.lastId} + 1` }
        }).returning().get();
      const id = String(lastId);
      if (!db.select({ id: table.id }).from(table).where(eq(table.id, id)).get()) return id;
    }
  }
  return {
    list(projectId: string) {
      return db.select().from(automations).where(eq(automations.projectId, projectId)).all();
    },
    due(now: string) {
      return db.select().from(automations).where(and(eq(automations.enabled, true), lte(automations.nextAt, now))).all();
    },
    save(item: Omit<Automation, "id"> & { id?: string }) {
      return sqlite.transaction(() => {
        const saved = { ...item, id: item.id ?? nextId("automation") };
        db.insert(automations).values(saved).onConflictDoUpdate({ target: automations.id, set: saved }).run();
        return saved;
      }).immediate();
    },
    remove(id: string) {
      db.delete(automations).where(eq(automations.id, id)).run();
    },
    unread(id: string) {
      return db.select({ count: count() }).from(automationRuns)
        .where(and(eq(automationRuns.automationId, id), eq(automationRuns.unread, true))).get()?.count ?? 0;
    },
    isRunning(id: string) {
      return !!db.select({ id: automationRuns.id }).from(automationRuns)
        .where(and(eq(automationRuns.automationId, id), running)).get();
    },
    listRunning(): Array<{ automation: Automation; run: AutomationRun }> {
      const rows = db.select().from(automationRuns).where(running).all();
      const result: Array<{ automation: Automation; run: AutomationRun }> = [];
      for (const run of rows) {
        const automation = db.select().from(automations).where(eq(automations.id, run.automationId)).get();
        if (automation) {
          result.push({ automation, run });
        }
      }
      return result;
    },
    getRun(runId: string): AutomationRun | null {
      return db.select().from(automationRuns).where(eq(automationRuns.id, runId)).get() ?? null;
    },
    history(id: string, options?: { limit?: number; includeTrace?: boolean }) {
      const baseQuery = db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
        .orderBy(desc(automationRuns.startedAt));
      const rows = options?.limit ? baseQuery.limit(options.limit).all() : baseQuery.all();
      if (options?.includeTrace === false) {
        return rows.map(summarizeRun);
      }
      return rows;
    },
    listFindingStates(automationId: string): AutomationFindingState[] {
      return db.select().from(automationFindings)
        .where(eq(automationFindings.automationId, automationId))
        .orderBy(desc(automationFindings.lastSeenAt))
        .all();
    },
    upsertFindingState(state: AutomationFindingState): AutomationFindingState {
      db.insert(automationFindings).values(state).onConflictDoUpdate({
        target: [automationFindings.automationId, automationFindings.key],
        set: {
          status: state.status,
          title: state.title,
          action: state.action,
          lastSeenAt: state.lastSeenAt,
          seenCount: state.seenCount,
          snoozedUntil: state.snoozedUntil ?? null,
          linkedTaskId: state.linkedTaskId ?? null,
          updatedAt: state.updatedAt
        }
      }).run();
      return state;
    },
    setFindingStatus(input: {
      automationId: string;
      key: string;
      status: AutomationFindingStatus;
      snoozedUntil?: string | null;
      linkedTaskId?: string | null;
      title?: string;
      action?: string;
    }): AutomationFindingState {
      const now = new Date().toISOString();
      const existing = db.select().from(automationFindings)
        .where(and(eq(automationFindings.automationId, input.automationId), eq(automationFindings.key, input.key)))
        .get();
      const next: AutomationFindingState = {
        automationId: input.automationId,
        key: input.key,
        status: input.status,
        title: input.title ?? existing?.title ?? input.key,
        action: input.action ?? existing?.action ?? "",
        firstSeenAt: existing?.firstSeenAt ?? now,
        lastSeenAt: existing?.lastSeenAt ?? now,
        seenCount: existing?.seenCount ?? 1,
        snoozedUntil: input.snoozedUntil !== undefined ? input.snoozedUntil : (input.status === "snoozed" ? existing?.snoozedUntil ?? null : null),
        linkedTaskId: input.linkedTaskId !== undefined ? input.linkedTaskId : (existing?.linkedTaskId ?? null),
        updatedAt: now
      };
      db.insert(automationFindings).values(next).onConflictDoUpdate({
        target: [automationFindings.automationId, automationFindings.key],
        set: {
          status: next.status,
          title: next.title,
          action: next.action,
          snoozedUntil: next.snoozedUntil ?? null,
          linkedTaskId: next.linkedTaskId ?? null,
          updatedAt: next.updatedAt
        }
      }).run();
      return next;
    },
    start(run: Omit<AutomationRun, "id"> & { id?: string }, nextAt?: string) {
      return sqlite.transaction(() => {
        if (nextAt && !db.update(automations).set({ nextAt }).where(and(
          eq(automations.id, run.automationId), eq(automations.enabled, true),
          lte(automations.nextAt, run.startedAt)
        )).run().changes) return null;
        const started = { ...run, id: run.id ?? nextId("run") };
        return db.insert(automationRuns).values(started).onConflictDoNothing().run().changes ? started : null;
      }).immediate();
    },
    update(run: AutomationRun) {
      db.update(automationRuns).set(run).where(eq(automationRuns.id, run.id)).run();
    },
    recover(shouldRecover: (id: string) => boolean = () => true) {
      for (const run of db.select().from(automationRuns).where(running).all()) {
        if (!shouldRecover(run.automationId)) continue;
        const item = db.select().from(automations).where(eq(automations.id, run.automationId)).get();
        const excerpt = extractRecoveredProgress(run.result);
        const nextResult = {
          ...run.result,
          interruptedByRestart: true,
          summary: excerpt
            ? `Server stopped during execution. Preserved progress before restart:\n\n${excerpt}`
            : "Server stopped during execution. Check before retrying."
        };
        delete nextResult.liveOutput;
        delete nextResult.errorDetail;
        db.update(automationRuns).set({
          finishedAt: new Date().toISOString(),
          status: excerpt ? "partial" : "failed",
          unread: item?.config.notify !== "never",
          result: nextResult
        }).where(eq(automationRuns.id, run.id)).run();
      }
    }
  };
}

function extractRecoveredProgress(result: AutomationRun["result"]): string | null {
  if (result.liveOutput?.trim()) {
    return result.liveOutput.trim().slice(0, 4000);
  }
  const completedSteps = (result.steps ?? []).filter((step) => step.status === "succeeded");
  if (completedSteps.length > 0) {
    return completedSteps
      .map((step) => `### ${step.label}${step.duty ? ` (${step.duty})` : ""}\n${(step.output ?? "").trim().slice(0, 1500)}`)
      .join("\n\n")
      .slice(0, 4000);
  }
  const reasoningNotes: string[] = [];
  for (const item of result.trace ?? []) {
    if (item.status !== "succeeded" || item.kind !== "reasoning") continue;
    const text = (item.output?.trim() || item.title?.trim() || "").replace(/\s+/g, " ");
    if (text && !reasoningNotes.includes(text)) {
      reasoningNotes.push(text);
    }
  }
  if (reasoningNotes.length > 0) {
    return reasoningNotes.slice(-5).map((note) => `- ${note}`).join("\n").slice(0, 4000);
  }
  const completedCommands = (result.trace ?? [])
    .filter((item) => item.status === "succeeded" && item.title?.trim())
    .slice(-5)
    .map((item) => `- ${item.title.trim()}`);
  return completedCommands.length > 0 ? completedCommands.join("\n").slice(0, 4000) : null;
}
