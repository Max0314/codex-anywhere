import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EngineFailure } from "../shared/engine-error.js";

type State = "pending" | "accepted" | "failed" | "unknown" | "acknowledged";
type Op = { digest: string; status: State; data: string | null };
type Draft = {
  id: string;
  instance: string;
  cwd: string;
  session: string | null;
  op: string | null;
};
export type OpReply = {
  status: State;
  sessionId?: string;
  draftId?: string;
  runId?: string;
  code?: string;
  failure?: EngineFailure;
};
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, normalize(v)]),
    );
  return value;
}
export class EngineStore {
  private db: DatabaseSync;
  constructor(
    path: string,
    readonly binding: string,
  ) {
    if (path !== ":memory:")
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS operation(binding TEXT, id TEXT, digest TEXT NOT NULL, status TEXT NOT NULL, data TEXT, created INTEGER NOT NULL, PRIMARY KEY(binding,id));
      CREATE TABLE IF NOT EXISTS draft(binding TEXT,id TEXT,instance TEXT NOT NULL,cwd TEXT NOT NULL,session TEXT,op TEXT,PRIMARY KEY(binding,id));
      CREATE TABLE IF NOT EXISTS operation_target(binding TEXT,id TEXT,engine TEXT,instance TEXT,session TEXT,draft TEXT,action TEXT,PRIMARY KEY(binding,id));
      CREATE TABLE IF NOT EXISTS managed(binding TEXT,instance TEXT,id TEXT,cwd TEXT,parent TEXT,PRIMARY KEY(binding,instance,id));`);
    this.db
      .prepare(
        "UPDATE operation SET status='unknown' WHERE binding=? AND status='pending'",
      )
      .run(binding);
    this.db
      .prepare(
        "DELETE FROM operation WHERE created<? AND status IN ('accepted','failed','acknowledged')",
      )
      .run(Date.now() - 86400000);
    this.db.exec(
      "DELETE FROM operation_target WHERE NOT EXISTS (SELECT 1 FROM operation WHERE operation.binding=operation_target.binding AND operation.id=operation_target.id)",
    );
  }
  close() {
    this.db.close();
  }
  transaction<T>(body: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  operation(id: string): OpReply | null {
    const row = this.db
      .prepare("SELECT status,data FROM operation WHERE binding=? AND id=?")
      .get(this.binding, id) as Op | undefined;
    return row ? { ...JSON.parse(row.data || "{}"), status: row.status } : null;
  }
  reserve(id: string, action: string, payload: unknown): OpReply | null {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        id,
      )
    )
      throw Error("operation_id_invalid");
    const digest = createHash("sha256")
      .update(JSON.stringify([action, normalize(payload)]))
      .digest("hex");
    const row = this.db
      .prepare("SELECT digest FROM operation WHERE binding=? AND id=?")
      .get(this.binding, id);
    if (row) {
      if (row.digest !== digest) throw Error("operation_conflict");
      return this.operation(id);
    }
    const age = Date.now() - parseInt(id.replaceAll("-", "").slice(0, 12), 16);
    if (age > 86400000 || age < -300000) throw Error("operation_expired");
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO operation VALUES(?,?,?,'pending',NULL,?)")
        .run(this.binding, id, digest, Date.now());
      const p = payload as Record<string, unknown> | null;
      if (typeof p?.instanceId === "string")
        this.db
          .prepare("INSERT INTO operation_target VALUES(?,?,?,?,?,?,?)")
          .run(
            this.binding,
            id,
            String(p.engine),
            p.instanceId,
            String(p.sessionId || ""),
            String(p.draftId || ""),
            action,
          );
    });
    return null;
  }
  target(id: string) {
    return this.db
      .prepare(
        "SELECT engine,instance,session,draft,action FROM operation_target WHERE binding=? AND id=?",
      )
      .get(this.binding, id) as
      | {
          engine: string;
          instance: string;
          session: string;
          draft: string;
          action: string;
        }
      | undefined;
  }
  settle(id: string, status: State, data: Omit<OpReply, "status"> = {}) {
    this.db
      .prepare("UPDATE operation SET status=?,data=? WHERE binding=? AND id=?")
      .run(status, JSON.stringify(data), this.binding, id);
    return { ...data, status };
  }
  draft(instance: string, cwd: string) {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO draft VALUES(?,?,?,?,NULL,NULL)")
      .run(this.binding, id, instance, cwd);
    return id;
  }
  getDraft(instance: string, id: string) {
    return this.db
      .prepare("SELECT * FROM draft WHERE binding=? AND instance=? AND id=?")
      .get(this.binding, instance, id) as Draft | undefined;
  }
  claim(instance: string, id: string, op: string) {
    const changed = this.db
      .prepare(
        "UPDATE draft SET op=? WHERE binding=? AND instance=? AND id=? AND op IS NULL AND session IS NULL",
      )
      .run(op, this.binding, instance, id);
    if (!changed.changes) throw Error("draft_busy");
  }
  manage(instance: string, id: string, cwd: string, parent: string | null) {
    this.db
      .prepare("INSERT OR IGNORE INTO managed VALUES(?,?,?,?,?)")
      .run(this.binding, instance, id, cwd, parent);
  }
  bind(instance: string, id: string, session: string, op: string) {
    const draft = this.getDraft(instance, id);
    if (!draft || draft.op !== op) throw Error("draft_mismatch");
    this.manage(instance, session, draft.cwd, null);
    this.db
      .prepare("UPDATE draft SET session=? WHERE binding=? AND id=?")
      .run(session, this.binding, id);
  }
  release(op: string) {
    this.db
      .prepare(
        "UPDATE draft SET op=NULL WHERE binding=? AND op=? AND session IS NULL",
      )
      .run(this.binding, op);
  }
  resolve(id: string) {
    return this.transaction(() => {
      const result = this.operation(id);
      if (!result) throw Error("operation_expired");
      if (result.status === "acknowledged") return result;
      if (result.status !== "unknown") throw Error("operation_not_unknown");
      this.release(id);
      return this.settle(id, "acknowledged");
    });
  }
}
