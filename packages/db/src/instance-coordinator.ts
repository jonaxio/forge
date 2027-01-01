import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { chmodSync, realpathSync } from "node:fs";

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export type InstanceCoordinatorOptions = {
  pid?: number;
  buildTime?: number;
  codeRevision?: string;
};

export type PeerInstanceInfo = {
  id: string;
  port: number;
  buildTime: number;
  codeRevision: string;
};

// This sidecar contains only local process metadata, never task payloads or credentials.
export function createInstanceCoordinator(
  filename: string,
  port: number,
  pidOrOptions: number | InstanceCoordinatorOptions = process.pid
) {
  const options: InstanceCoordinatorOptions =
    typeof pidOrOptions === "number" ? { pid: pidOrOptions } : pidOrOptions;
  const pid = options.pid ?? process.pid;
  const buildTime = Math.max(0, Math.trunc(options.buildTime ?? 0));
  const codeRevision = options.codeRevision?.trim() ?? "";
  const path = realpathSync(filename) + ".instances";
  const db = new Database(path);
  chmodSync(path, 0o600);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS instances (
      id TEXT PRIMARY KEY, pid INTEGER NOT NULL, port INTEGER NOT NULL,
      heartbeat INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
      build_time INTEGER NOT NULL DEFAULT 0, code_revision TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS leases (
      resource TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS departures (epoch INTEGER NOT NULL);
    INSERT INTO departures SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM departures);
    CREATE TRIGGER IF NOT EXISTS notify_departure AFTER DELETE ON instances
      BEGIN UPDATE departures SET epoch = epoch + 1; END;
  `);
  const existingColumns = new Set(
    (db.prepare("PRAGMA table_info(instances)").all() as Array<{ name: string }>).map(col => col.name)
  );
  if (!existingColumns.has("build_time")) {
    db.exec("ALTER TABLE instances ADD COLUMN build_time INTEGER NOT NULL DEFAULT 0");
  }
  if (!existingColumns.has("code_revision")) {
    db.exec("ALTER TABLE instances ADD COLUMN code_revision TEXT NOT NULL DEFAULT ''");
  }
  const id = randomUUID();
  db.prepare(
    "INSERT INTO instances(id,pid,port,heartbeat,build_time,code_revision) VALUES(?,?,?,?,?,?)"
  ).run(id, pid, port, Date.now(), buildTime, codeRevision);
  const insert = db.prepare("INSERT OR IGNORE INTO leases(resource,owner) VALUES(?,?)");
  const remove = db.prepare("DELETE FROM leases WHERE resource=? AND owner=?");
  const takeover = db.prepare("UPDATE leases SET owner=? WHERE resource='scheduler' AND owner=?");
  const holder = db.prepare(
    "SELECT id, port, build_time AS buildTime, code_revision AS codeRevision FROM leases JOIN instances ON owner=id WHERE resource=?"
  );
  const active = new Set<string>();
  let closed = false;
  let dirty = false;
  let revisions = "";
  const epoch = db.prepare("SELECT epoch FROM departures").pluck();
  let seenEpoch = epoch.get();

  function owner(key: string) {
    if (closed || !db.open) return undefined;
    return holder.get(key) as PeerInstanceInfo | undefined;
  }
  function claim(key: string) {
    if (closed || !db.open) return false;
    return insert.run(key, id).changes === 1;
  }
  const claimSchedulerTx = db.transaction(() => {
    if (claim("scheduler")) return true;
    const current = owner("scheduler");
    if (!current) return claim("scheduler");
    if (current.id === id) return true;
    if (
      buildTime > 0 &&
      current.buildTime < buildTime &&
      (!codeRevision || current.codeRevision !== codeRevision)
    ) {
      if (takeover.run(id, current.id).changes === 1) {
        dirty = true;
        return true;
      }
    }
    return false;
  });
  function claimScheduler() {
    if (closed || !db.open) return false;
    return claimSchedulerTx.immediate();
  }
  function release(key: string) {
    if (closed || !db.open) return;
    if (!active.has(key)) remove.run(key, id);
  }
  // Keep ownership while background work continues after the HTTP response.
  function enter(key: string) {
    if (active.has(key) || (!claim(key) && owner(key)?.id !== id)) return false;
    active.add(key);
    return true;
  }
  function leave(key: string, keep = false) {
    active.delete(key);
    if (!keep) release(key);
  }

  const peersQuery = db.prepare(
    "SELECT id,pid,port,revision,heartbeat,build_time AS buildTime,code_revision AS codeRevision FROM instances WHERE id<>? ORDER BY id"
  );
  const update = db.prepare("UPDATE instances SET heartbeat=?, revision=revision+? WHERE id=?");
  const forget = db.prepare("DELETE FROM instances WHERE id=? AND heartbeat=?");
  const beat = db.transaction(() => {
    const now = Date.now();
    update.run(now, dirty ? 1 : 0, id);
    const versions: string[] = [];
    for (const row of peersQuery.all(id) as Array<{ id: string; pid: number; revision: number; heartbeat: number }>) {
      // A slow or suspended live process must never lose a running Agent.
      if (!alive(row.pid)) {
        forget.run(row.id, row.heartbeat);
      } else {
        versions.push(row.id + ":" + row.revision);
      }
    }
    return { epoch: epoch.get(), versions: versions.join(",") };
  });
  function listPeers(): PeerInstanceInfo[] {
    if (closed || !db.open) return [];
    const live: PeerInstanceInfo[] = [];
    for (const row of peersQuery.all(id) as Array<PeerInstanceInfo & { pid: number; heartbeat: number }>) {
      if (alive(row.pid)) {
        live.push({
          id: row.id,
          port: row.port,
          buildTime: row.buildTime,
          codeRevision: row.codeRevision
        });
      }
    }
    return live;
  }
  return {
    id, port, buildTime, codeRevision, owner, enter, leave, release, claim, claimScheduler,
    peers: listPeers,
    changed() { dirty = true; },
    busy() {
      if (closed || !db.open) return false;
      return Boolean(db.prepare("SELECT 1 FROM leases WHERE owner=? AND resource <> 'scheduler' LIMIT 1").get(id));
    },
    heartbeat() {
      if (closed || !db.open) return { changed: false, departed: false };
      const result = beat.immediate();
      dirty = false;
      const departed = result.epoch !== seenEpoch;
      const changed = result.versions !== revisions || departed;
      seenEpoch = result.epoch;
      revisions = result.versions;
      return { changed, departed };
    },
    close() {
      if (closed) return;
      closed = true;
      if (!db.open) return;
      try {
        db.prepare("DELETE FROM instances WHERE id=?").run(id);
      } catch {
        // Ignore shutdown lock or closed-connection races.
      } finally {
        try {
          if (db.open) db.close();
        } catch {
          // Ignore already-closed connection errors.
        }
      }
    }
  };
}

export type InstanceCoordinator = ReturnType<typeof createInstanceCoordinator>;
