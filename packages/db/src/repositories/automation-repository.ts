import type Database from "better-sqlite3";
import { and, count, desc, eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { initializeSqliteSchema, migrateAutomationPermissions } from "../migrations/sqlite.js";
import { automations, automationRuns, automationSequences } from "../schema/index.js";
import type { Automation, AutomationRun } from "../contracts.js";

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
    history(id: string) {
      return db.select().from(automationRuns).where(eq(automationRuns.automationId, id))
        .orderBy(desc(automationRuns.startedAt)).all();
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
        db.update(automationRuns).set({
          finishedAt: new Date().toISOString(), status: "failed", unread: item?.config.notify !== "never",
          result: { ...run.result, summary: "Server stopped during execution. Check before retrying." }
        }).where(eq(automationRuns.id, run.id)).run();
      }
    }
  };
}
