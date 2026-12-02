import { createHash } from "node:crypto";
import type { AuditEntry } from "../shared/types.ts";
import type { Db } from "./db.ts";

const GENESIS = "0".repeat(64);

type Row = Omit<AuditEntry, "detail"> & { detail: string };

const digest = (r: Omit<Row, "id" | "hash">) =>
  createHash("sha256")
    .update(JSON.stringify([r.prevHash, r.ts, r.runId, r.stepId, r.userId, r.event, r.detail]))
    .digest("hex");

/** Appends an entry whose hash covers the previous entry, so edits to earlier rows are detectable. */
export function record(
  db: Db,
  e: { runId?: string; stepId?: string; userId: string; event: string; detail?: Record<string, unknown> },
): void {
  const last = db.prepare("SELECT hash FROM audit ORDER BY id DESC LIMIT 1").get() as { hash: string } | undefined;
  const row = {
    ts: new Date().toISOString(),
    runId: e.runId ?? null,
    stepId: e.stepId ?? null,
    userId: e.userId,
    event: e.event,
    detail: JSON.stringify(e.detail ?? {}),
    prevHash: last?.hash ?? GENESIS,
  };
  db.prepare("INSERT INTO audit (ts,runId,stepId,userId,event,detail,prevHash,hash) VALUES (?,?,?,?,?,?,?,?)").run(
    row.ts, row.runId, row.stepId, row.userId, row.event, row.detail, row.prevHash, digest(row),
  );
}

export function listAudit(db: Db, userId?: string): AuditEntry[] {
  const rows = (
    userId
      ? db.prepare("SELECT * FROM audit WHERE userId=? ORDER BY id DESC LIMIT 300").all(userId)
      : db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 300").all()
  ) as unknown as Row[];
  return rows.map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
}

export function verifyChain(db: Db): { ok: boolean; entries: number; brokenAt?: number } {
  const rows = db.prepare("SELECT * FROM audit ORDER BY id").all() as unknown as Row[];
  let prev = GENESIS;
  for (const r of rows) {
    if (r.prevHash !== prev || r.hash !== digest(r)) return { ok: false, entries: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, entries: rows.length };
}
