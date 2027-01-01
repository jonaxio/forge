import Database from "better-sqlite3";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createInstanceCoordinator } from "./instance-coordinator.js";

it("keeps live leases, signals peer changes once and reclaims departed resources", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-lease-"));
  const file = join(dir, "test.sqlite");
  writeFileSync(file, "");
  const a = createInstanceCoordinator(file, 8666);
  const b = createInstanceCoordinator(file, 18666);
  const c = createInstanceCoordinator(file, 28666);
  try {
    a.heartbeat();
    b.heartbeat();
    expect(a.claim("scheduler")).toBe(true);
    expect(b.claim("scheduler")).toBe(false);
    expect(a.busy()).toBe(false);
    expect(b.enter("task:one")).toBe(true);
    b.leave("task:one", true);
    expect(a.enter("task:one")).toBe(false);
    expect(b.busy()).toBe(true);
    b.changed();
    b.heartbeat();
    expect(a.heartbeat().changed).toBe(true);
    expect(a.heartbeat().changed).toBe(false);
    b.close();
    expect(c.heartbeat().departed).toBe(true);
    expect(a.heartbeat().departed).toBe(true);
    expect(a.claim("task:one")).toBe(true);
    expect(a.heartbeat().departed).toBe(false);
  } finally {
    a.close();
    c.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("migrates legacy .instances schema in-place and hands scheduler lease to newer builds", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scheduler-takeover-"));
  const file = join(dir, "test.sqlite");
  writeFileSync(file, "");
  const sidecarPath = realpathSync(file) + ".instances";

  // Pre-create legacy instances schema without build_time / code_revision columns
  const legacyDb = new Database(sidecarPath);
  legacyDb.exec(`
    CREATE TABLE instances (
      id TEXT PRIMARY KEY, pid INTEGER NOT NULL, port INTEGER NOT NULL,
      heartbeat INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE leases (
      resource TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE
    );
    CREATE TABLE departures (epoch INTEGER NOT NULL);
    INSERT INTO departures VALUES (0);
  `);
  legacyDb.close();

  const legacyManaged = createInstanceCoordinator(file, 18666, {
    buildTime: 1000,
    codeRevision: "oldrev1111"
  });
  const newerDev = createInstanceCoordinator(file, 8666, {
    buildTime: 2000,
    codeRevision: "newrev2222"
  });
  const sameRevPeer = createInstanceCoordinator(file, 28666, {
    buildTime: 2500,
    codeRevision: "newrev2222"
  });
  try {
    // Older managed instance starts first and holds scheduler
    expect(legacyManaged.claimScheduler()).toBe(true);
    expect(legacyManaged.owner("scheduler")?.port).toBe(18666);

    // Newer build takes over scheduler; older build yields on next check
    expect(newerDev.claimScheduler()).toBe(true);
    expect(newerDev.owner("scheduler")?.port).toBe(8666);
    expect(legacyManaged.claimScheduler()).toBe(false);

    // Same codeRevision does not steal scheduler needlessly
    expect(sameRevPeer.claimScheduler()).toBe(false);
    expect(newerDev.owner("scheduler")?.port).toBe(8666);

    // Peers report build metadata accurately
    expect(newerDev.peers()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ port: 18666, buildTime: 1000, codeRevision: "oldrev1111" }),
        expect.objectContaining({ port: 28666, buildTime: 2500, codeRevision: "newrev2222" })
      ])
    );

    // When newer instances exit, managed instance reclaims scheduler as fallback
    newerDev.close();
    sameRevPeer.close();
    // Late async cleanup after close must not throw on a closed SQLite connection.
    expect(() => newerDev.release("automation:late")).not.toThrow();
    expect(() => newerDev.leave("task:late")).not.toThrow();
    expect(newerDev.owner("scheduler")).toBeUndefined();
    expect(newerDev.claim("automation:late")).toBe(false);
    expect(newerDev.claimScheduler()).toBe(false);
    expect(newerDev.peers()).toEqual([]);
    expect(newerDev.busy()).toBe(false);
    expect(newerDev.heartbeat()).toEqual({ changed: false, departed: false });
    expect(() => newerDev.close()).not.toThrow();
    expect(legacyManaged.claimScheduler()).toBe(true);
    expect(legacyManaged.owner("scheduler")?.port).toBe(18666);
  } finally {
    legacyManaged.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
