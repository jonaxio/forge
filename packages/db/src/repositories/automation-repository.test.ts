import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { createAutomationRepository } from "./automation-repository.js";
import type { AutomationRun } from "../contracts.js";

it("preserves old links and allocates independent numeric IDs across upgrades and deletions", () => {
  const sqlite = new Database(":memory:");
  const legacy = createAutomationRepository(sqlite);
  const item = {
    projectId: "p", nextAt: "2026", enabled: true,
    config: { name: "T", goal: "Check", intervalMinutes: 60, mode: "report", notify: "changes", modelConfigId: null }
  } as const;
  const run: Omit<AutomationRun, "id"> = {
    automationId: "legacy", startedAt: "2026", finishedAt: "2026", status: "succeeded", unread: false,
    result: { mode: "report", summary: "Done", findings: [] }
  };
  legacy.save({ ...item, id: "legacy" });
  legacy.start({ ...run, id: "old-run" });
  sqlite.exec("DROP TABLE automation_sequences");

  const repo = createAutomationRepository(sqlite);
  expect(repo.history("legacy")).toEqual([{ ...run, id: "old-run" }]);
  expect(repo.start(run)?.id).toBe("1");
  const first = repo.save(item);
  expect(first.id).toBe("1");
  expect(repo.save({ ...first, enabled: false }).id).toBe("1");
  expect(repo.start({ ...run, automationId: first.id })?.id).toBe("2");
  repo.remove(first.id);

  const reopened = createAutomationRepository(sqlite);
  expect(reopened.save(item).id).toBe("2");
  expect(reopened.start(run)?.id).toBe("3");
  expect(reopened.history("legacy").map(entry => entry.id)).toContain("old-run");
  sqlite.close();
});

it("removes obsolete capability selections once without widening saved permissions", () => {
  const sqlite = new Database(":memory:");
  createAutomationRepository(sqlite);
  const config = {
    name: "Patrol", goal: "Check", intervalMinutes: 60, mode: "execute", notify: "changes",
    modelConfigId: null, authorizedWorkspace: "/tmp", codexSandbox: "workspace-write"
  };
  sqlite.prepare("INSERT INTO automations VALUES ('a', 'p', ?, 1, '2026')")
    .run(JSON.stringify({ ...config, requiredCapabilities: ["network"] }));
  for (let i = 0; i < 2; i++) {
    const repo = createAutomationRepository(sqlite);
    expect(repo.list("p")).toEqual([{ id: "a", projectId: "p", enabled: true, nextAt: "2026", config }]);
  }
  sqlite.close();
});

it("upgrades existing projects twice, claims one run and preserves enabled state after crash recovery", () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT, artifact_storage_mode TEXT, db_strategy TEXT,
    created_at TEXT, updated_at TEXT
  );
  INSERT INTO projects VALUES ('p','TEST-测试项目','local-only','sqlite','2026','2026');`);
  const repo = createAutomationRepository(sqlite);
  repo.save({
    id: "a", projectId: "p", nextAt: "2026", enabled: true,
    config: { name: "T", goal: "Edit", intervalMinutes: 60, mode: "execute", notify: "changes", modelConfigId: null }
  });
  const run: AutomationRun = {
    id: "r", automationId: "a", startedAt: "2027", finishedAt: null, status: "running", unread: false,
    result: { mode: "execute", summary: "", findings: [] }
  };
  expect(repo.start(run, "2028")).toEqual(run);
  expect(repo.start({ ...run, id: "r2" })).toBeNull();
  expect(repo.due("2027")).toEqual([]);
  const reopened = createAutomationRepository(sqlite);
  reopened.recover();
  expect(reopened.history("a")).toMatchObject([{ status: "failed", unread: true }]);
  expect(reopened.list("p")).toMatchObject([{ enabled: true }]);
  expect(sqlite.prepare("SELECT name FROM projects").get()).toEqual({ name: "TEST-测试项目" });
  sqlite.exec("DELETE FROM projects");
  expect(repo.history("a")).toEqual([]);
  expect(repo.list("p")).toEqual([]);
  sqlite.close();
});

it("lists running automations and preserves completed progress as partial during crash recovery", () => {
  const sqlite = new Database(":memory:");
  const repo = createAutomationRepository(sqlite);
  repo.save({
    id: "patrol", projectId: "p", nextAt: "2026", enabled: true,
    config: { name: "Patrol", goal: "Check", intervalMinutes: 60, mode: "execute", notify: "changes", modelConfigId: null }
  });
  const started = repo.start({
    id: "run-1",
    automationId: "patrol",
    startedAt: "2026-12-31T10:00:00.000Z",
    finishedAt: null,
    status: "running",
    unread: false,
    result: {
      mode: "execute",
      summary: "",
      findings: [],
      sessionId: "sess-crash-1",
      trace: [
        {
          id: "r1",
          kind: "reasoning",
          title: "Patched bug",
          output: "Committed fix abc1234 and verified E2E.",
          status: "succeeded"
        }
      ]
    }
  });
  expect(started).not.toBeNull();
  expect(repo.listRunning()).toEqual([
    expect.objectContaining({
      automation: expect.objectContaining({ id: "patrol" }),
      run: expect.objectContaining({ id: "run-1" })
    })
  ]);

  repo.recover();
  expect(repo.listRunning()).toEqual([]);
  const [recovered] = repo.history("patrol");
  expect(recovered).toMatchObject({
    status: "partial",
    unread: true,
    result: {
      sessionId: "sess-crash-1"
    }
  });
  expect(recovered?.result.summary).toContain("Server stopped during execution.");
  expect(recovered?.result.summary).toContain("abc1234");
  sqlite.close();
});
