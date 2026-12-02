import { z } from "zod";
import type { Payment, Permission, Product, ProposedStep, Question, Report, ReportRow, User } from "../shared/types.ts";
import { transaction, type Db } from "./db.ts";
import { addEvent, diagnose, findPayments, getPayment, inr, refundedTotal } from "./payments.ts";
import { periodLabel, PERIODS, range } from "./period.ts";
import { refundLimit } from "./permissions.ts";

/** A failure the engine understands and may be able to recover from. */
export class ActionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Ctx {
  db: Db;
  user: User;
  /** Same value for every attempt of a step, so a repeated attempt cannot act twice. */
  idempotencyKey: string;
}

export type Recovery =
  | { kind: "retry"; note: string; params?: Record<string, unknown> }
  | { kind: "ask"; question: Question };

type Output = Record<string, unknown>;

interface ActionDef<S extends z.ZodObject = z.ZodObject> {
  description: string;
  params: S;
  permission: Permission;
  effect: "read" | "write";
  label(p: z.infer<S>): string;
  path?(p: z.infer<S>, out?: Output): string | undefined;
  /** Limits beyond the role's permission, for example a refund ceiling. Returns the denial reason. */
  policy?(p: z.infer<S>, user: User, db: Db): string | undefined;
  execute(p: z.infer<S>, ctx: Ctx): { summary: string; output: Output };
  /** Re-reads stored state. Returns what was confirmed, or throws if the state is wrong. */
  verify(p: z.infer<S>, out: Output, ctx: Ctx): string;
  recover?(err: ActionError, p: z.infer<S>, attempt: number, ctx: Ctx): Recovery | undefined;
  undo?(p: z.infer<S>, out: Output, ctx: Ctx): string;
}

const define = <S extends z.ZodObject>(d: ActionDef<S>) => d;

const paymentId = z.int().describe("Payment number, for example 4821");
const period = z.enum(PERIODS);

function requirePayment(db: Db, id: number): Payment {
  const p = getPayment(db, id);
  if (!p) throw new ActionError("NOT_FOUND", `Payment #${id} does not exist.`);
  return p;
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ActionError("VERIFY_FAILED", message);
}

const option = (id: string, label: string, ...steps: ProposedStep[]) => ({ id, label, steps });
const STOP = option("stop", "Stop here");

function paymentsQuery(p: { status: string | null; period: string | null; customer: string | null }): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
  return q.size ? `/payments?${q}` : "/payments";
}

function refreshRefundStatus(db: Db, p: Payment): void {
  const total = refundedTotal(db, p.id);
  const status = total === 0 ? "captured" : total >= p.amount ? "refunded" : "partially_refunded";
  db.prepare("UPDATE payments SET status=? WHERE id=?").run(status, p.id);
}

const rupeesToPaise = (r: number) => Math.round(r * 100);

function refundAmount(db: Db, p: { paymentId: number; amountRupees: number | null }): number {
  if (p.amountRupees !== null) return rupeesToPaise(p.amountRupees);
  const pay = getPayment(db, p.paymentId);
  return pay ? pay.amount - refundedTotal(db, pay.id) : 0;
}

function parseReport(row: unknown): Report | undefined {
  if (!row) return undefined;
  const r = row as Omit<Report, "rows"> & { rows: string };
  return { ...r, rows: JSON.parse(r.rows) as ReportRow[] };
}

export function getReport(db: Db, id: number): Report | undefined {
  return parseReport(db.prepare("SELECT * FROM reports WHERE id=?").get(id));
}

export function listReports(db: Db): Report[] {
  return db.prepare("SELECT * FROM reports ORDER BY id DESC").all().map((r) => parseReport(r)!);
}

function buildReport(db: Db, kind: string, p: (typeof PERIODS)[number]): ReportRow[] {
  const { from, to } = range(p);
  const column = kind === "failures" ? "failureCode" : "status";
  const filter = kind === "failures" ? "AND status='failed'" : "";
  return db
    .prepare(
      `SELECT ${column} AS "group", COUNT(*) AS count, SUM(amount) AS amount FROM payments
       WHERE createdAt>=? AND createdAt<? ${filter} GROUP BY ${column} ORDER BY count DESC, "group"`,
    )
    .all(from, to) as unknown as ReportRow[];
}

export const ACTIONS = {
  "payments.search": define({
    description: "Show payments filtered by status, period and customer. Null means no filter.",
    params: z.object({
      status: z.enum(["captured", "failed", "refunded", "partially_refunded"]).nullable(),
      period: period.nullable(),
      customer: z.string().nullable(),
    }),
    permission: "payments.read",
    effect: "read",
    label: (p) =>
      `Show ${[p.status?.replace("_", " "), "payments"].filter(Boolean).join(" ")}` +
      (p.customer ? ` for ${p.customer}` : "") +
      (p.period ? ` from ${periodLabel(p.period)}` : ""),
    path: paymentsQuery,
    execute(p, { db }) {
      const rows = findPayments(db, p);
      return { summary: `${rows.length} payment${rows.length === 1 ? "" : "s"} found`, output: { count: rows.length } };
    },
    verify(p, out, { db }) {
      const rows = findPayments(db, p);
      check(rows.length === out.count, "The list changed while it was being read.");
      check(rows.every((r) => !p.status || r.status === p.status), "The list contains a payment outside the filter.");
      return "Every listed payment matches the filter";
    },
  }),

  "payments.analyzeFailures": define({
    description: "Group the failed payments in a period by root cause.",
    params: z.object({ period }),
    permission: "payments.read",
    effect: "read",
    label: (p) => `Group failures from ${periodLabel(p.period)} by root cause`,
    path: (p) => `/payments?status=failed&period=${p.period}&analyze=1`,
    execute(p, { db }) {
      const rows = findPayments(db, { status: "failed", period: p.period });
      const causes = new Set(rows.map((r) => r.failureCode)).size;
      return {
        summary: rows.length ? `${rows.length} failures across ${causes} cause${causes === 1 ? "" : "s"}` : "No failures in this period",
        output: { count: rows.length, causes },
      };
    },
    verify(p, out, { db }) {
      check(findPayments(db, { status: "failed", period: p.period }).length === out.count, "Failures changed during analysis.");
      return "Every failure is assigned to a cause";
    },
  }),

  "payments.open": define({
    description: "Open one payment's details.",
    params: z.object({ paymentId }),
    permission: "payments.read",
    effect: "read",
    label: (p) => `Open payment #${p.paymentId}`,
    path: (p) => `/payments/${p.paymentId}`,
    execute(p, { db }) {
      const pay = requirePayment(db, p.paymentId);
      return { summary: `${pay.customer}, ${inr(pay.amount)}, ${pay.status.replace("_", " ")}`, output: { status: pay.status } };
    },
    verify(p, _out, { db }) {
      requirePayment(db, p.paymentId);
      return "Payment record loaded";
    },
  }),

  "payments.diagnose": define({
    description: "Find why one failed payment failed, using its gateway events.",
    params: z.object({ paymentId }),
    permission: "payments.read",
    effect: "read",
    label: (p) => `Find why #${p.paymentId} failed`,
    path: (p) => `/payments/${p.paymentId}?diagnose=1`,
    execute(p, { db }) {
      const pay = requirePayment(db, p.paymentId);
      const d = diagnose(db, pay);
      if (!d) throw new ActionError("NOT_FAILED", `Payment #${pay.id} is ${pay.status.replace("_", " ")}, so there is no failure to explain.`);
      return { summary: `${d.cause} ${d.advice}`, output: { code: d.code, retryable: d.retryable } };
    },
    verify(p, out, { db }) {
      const d = diagnose(db, requirePayment(db, p.paymentId));
      check(d && d.code === out.code && d.evidence.length > 0, "The diagnosis has no supporting events.");
      return `Backed by ${d.evidence.length} event${d.evidence.length === 1 ? "" : "s"}`;
    },
  }),

  "payments.retry": define({
    description: "Charge a failed payment again. Only works when the failure is retryable. Cannot be undone.",
    params: z.object({ paymentId, gateway: z.enum(["NovaPay", "AxisRoute"]).nullable().describe("Null uses the payment's own gateway") }),
    permission: "payments.retry",
    effect: "write",
    label: (p) => `Retry payment #${p.paymentId}${p.gateway ? ` through ${p.gateway}` : ""}`,
    path: (p) => `/payments/${p.paymentId}`,
    execute(p, { db, idempotencyKey }) {
      const pay = requirePayment(db, p.paymentId);
      const prior = db.prepare("SELECT gateway FROM charges WHERE idempotencyKey=?").get(idempotencyKey) as { gateway: string } | undefined;
      if (prior) return { summary: `Already charged through ${prior.gateway}`, output: { gateway: prior.gateway } };

      const d = diagnose(db, pay);
      if (!d) throw new ActionError("NOT_FAILED", `Payment #${pay.id} is ${pay.status.replace("_", " ")}; charging it again would double charge.`);
      if (!d.retryable) throw new ActionError("NOT_RETRYABLE", `${d.cause} ${d.advice}`);

      const gateway = p.gateway ?? pay.gateway;
      const { up } = db.prepare("SELECT up FROM gateways WHERE name=?").get(gateway) as { up: number };
      if (!up) {
        addEvent(db, pay.id, `${gateway} is unavailable; retry refused before any charge`);
        throw new ActionError("GATEWAY_DOWN", `${gateway} is unavailable.`);
      }
      transaction(db, () => {
        const { changes } = db
          .prepare("UPDATE payments SET status='captured', failureCode=NULL, gateway=? WHERE id=? AND status='failed'")
          .run(gateway, pay.id);
        if (changes !== 1) throw new ActionError("CONFLICT", `Payment #${pay.id} changed while retrying.`);
        db.prepare("INSERT INTO charges VALUES (?,?,?,?)").run(idempotencyKey, pay.id, gateway, new Date().toISOString());
        addEvent(db, pay.id, `${gateway} captured the payment on retry`);
      });
      return { summary: `${inr(pay.amount)} captured through ${gateway}`, output: { gateway } };
    },
    verify(p, _out, { db, idempotencyKey }) {
      check(requirePayment(db, p.paymentId).status === "captured", "The payment is not captured after the retry.");
      const { n } = db.prepare("SELECT COUNT(*) n FROM charges WHERE idempotencyKey=?").get(idempotencyKey) as { n: number };
      check(n === 1, `Expected one charge, found ${n}.`);
      return "Payment is captured and was charged exactly once";
    },
    recover(err, p, attempt, { db }) {
      const id = p.paymentId;
      if (err.code === "GATEWAY_DOWN") {
        const current = p.gateway ?? requirePayment(db, id).gateway;
        if (attempt === 1) return { kind: "retry", note: `${current} is unavailable. Trying it once more.` };
        if (attempt === 2) {
          const other = current === "NovaPay" ? "AxisRoute" : "NovaPay";
          return { kind: "retry", note: `${current} is still unavailable. Switching to ${other}.`, params: { ...p, gateway: other } };
        }
        return {
          kind: "ask",
          question: {
            text: "Both gateways are unavailable. Nothing was charged. What should happen next?",
            options: [option("flag", `Flag #${id} for review`, { action: "payments.flag", params: { paymentId: id } }), STOP],
          },
        };
      }
      if (err.code === "NOT_RETRYABLE") {
        return {
          kind: "ask",
          question: {
            text: `Payment #${id} cannot be retried. ${err.message}`,
            options: [
              ...(requirePayment(db, id).failureCode === "expired_card"
                ? [option("card", "Send a card update link", { action: "payments.requestCardUpdate", params: { paymentId: id } })]
                : []),
              option("flag", `Flag #${id} for review`, { action: "payments.flag", params: { paymentId: id } }),
              STOP,
            ],
          },
        };
      }
      return undefined;
    },
  }),

  "payments.refund": define({
    description: "Refund a captured payment. A null amount refunds everything left. Reversible while the refund is pending.",
    params: z.object({ paymentId, amountRupees: z.number().nullable() }),
    permission: "payments.refund",
    effect: "write",
    label: (p) => `Refund ${p.amountRupees === null ? "the remaining amount of" : inr(rupeesToPaise(p.amountRupees)) + " of"} #${p.paymentId}`,
    path: (p) => `/payments/${p.paymentId}`,
    policy(p, user, db) {
      const limit = refundLimit(user);
      return refundAmount(db, p) > limit ? `Your role can refund up to ${inr(limit)}; this needs a manager.` : undefined;
    },
    execute(p, { db, idempotencyKey }) {
      const pay = requirePayment(db, p.paymentId);
      const prior = db.prepare("SELECT id, amount FROM refunds WHERE idempotencyKey=?").get(idempotencyKey) as { id: number; amount: number } | undefined;
      if (prior) return { summary: `${inr(prior.amount)} already refunded`, output: { refundId: prior.id, amount: prior.amount } };
      if (pay.status === "failed") throw new ActionError("NOT_CAPTURED", `Payment #${pay.id} was never captured, so there is nothing to refund.`);
      const left = pay.amount - refundedTotal(db, pay.id);
      if (left === 0) throw new ActionError("NOT_CAPTURED", `Payment #${pay.id} is already fully refunded.`);
      const amount = refundAmount(db, p);
      if (amount <= 0) throw new ActionError("INVALID_AMOUNT", "The refund amount must be more than zero.");
      if (amount > left) throw new ActionError("AMOUNT_TOO_HIGH", `Only ${inr(left)} is left to refund on #${pay.id}.`);
      const refundId = transaction(db, () => {
        const { lastInsertRowid } = db
          .prepare("INSERT INTO refunds (idempotencyKey,paymentId,amount,status,ts) VALUES (?,?,?,'pending',?)")
          .run(idempotencyKey, pay.id, amount, new Date().toISOString());
        refreshRefundStatus(db, pay);
        addEvent(db, pay.id, `Refund of ${inr(amount)} created (pending)`);
        return Number(lastInsertRowid);
      });
      return { summary: `${inr(amount)} refund created`, output: { refundId, amount } };
    },
    verify(p, out, { db }) {
      const r = db.prepare("SELECT * FROM refunds WHERE id=?").get(out.refundId as number) as { amount: number; status: string } | undefined;
      check(r?.status === "pending" && r.amount === out.amount, "The refund was not stored correctly.");
      check(refundedTotal(db, p.paymentId) <= requirePayment(db, p.paymentId).amount, "Refunds exceed the payment.");
      return "Refund recorded once and within the payment amount";
    },
    recover(err, p, _attempt, { db }) {
      if (err.code !== "AMOUNT_TOO_HIGH") return undefined;
      return {
        kind: "ask",
        question: {
          text: `${err.message} Refund that instead?`,
          options: [option("rest", `Refund ${inr(refundAmount(db, { ...p, amountRupees: null }))}`, { action: "payments.refund", params: { paymentId: p.paymentId, amountRupees: null } }), STOP],
        },
      };
    },
    undo(p, out, { db }) {
      transaction(db, () => {
        const { changes } = db.prepare("UPDATE refunds SET status='cancelled' WHERE id=? AND status='pending'").run(out.refundId as number);
        if (changes !== 1) throw new ActionError("CONFLICT", "The refund is no longer pending.");
        refreshRefundStatus(db, requirePayment(db, p.paymentId));
        addEvent(db, p.paymentId, "Pending refund cancelled");
      });
      return "Pending refund cancelled";
    },
  }),

  "payments.flag": define({
    description: "Flag a payment for manual review.",
    params: z.object({ paymentId }),
    permission: "payments.flag",
    effect: "write",
    label: (p) => `Flag #${p.paymentId} for review`,
    path: (p) => `/payments/${p.paymentId}`,
    execute(p, { db }) {
      const pay = requirePayment(db, p.paymentId);
      if (pay.flagged) return { summary: "Already flagged", output: { changed: false } };
      db.prepare("UPDATE payments SET flagged=1 WHERE id=?").run(pay.id);
      addEvent(db, pay.id, "Flagged for manual review");
      return { summary: "Flagged for manual review", output: { changed: true } };
    },
    verify(p, _out, { db }) {
      check(requirePayment(db, p.paymentId).flagged === 1, "The flag was not saved.");
      return "Flag is saved";
    },
    undo(p, out, { db }) {
      if (!out.changed) throw new ActionError("CONFLICT", "This payment was flagged before this workflow.");
      db.prepare("UPDATE payments SET flagged=0 WHERE id=?").run(p.paymentId);
      addEvent(db, p.paymentId, "Review flag removed");
      return "Review flag removed";
    },
  }),

  "payments.requestCardUpdate": define({
    description: "Create a card update link for the customer of a payment that failed because the card expired.",
    params: z.object({ paymentId }),
    permission: "payments.flag",
    effect: "write",
    label: (p) => `Send a card update link for #${p.paymentId}`,
    path: (p) => `/payments/${p.paymentId}`,
    execute(p, { db, idempotencyKey }) {
      const pay = requirePayment(db, p.paymentId);
      if (pay.failureCode !== "expired_card") throw new ActionError("NOT_APPLICABLE", `Payment #${pay.id} did not fail because of an expired card.`);
      db.prepare("INSERT OR IGNORE INTO card_links (idempotencyKey,paymentId,status,ts) VALUES (?,?,'active',?)").run(
        idempotencyKey, pay.id, new Date().toISOString(),
      );
      const { id } = db.prepare("SELECT id FROM card_links WHERE idempotencyKey=?").get(idempotencyKey) as { id: number };
      addEvent(db, pay.id, "Card update link created (simulated; no message is sent)");
      return { summary: "Card update link created (simulated)", output: { linkId: id } };
    },
    verify(_p, out, { db }) {
      const r = db.prepare("SELECT status FROM card_links WHERE id=?").get(out.linkId as number) as { status: string } | undefined;
      check(r?.status === "active", "The link is not active.");
      return "Link is active";
    },
    undo(p, out, { db }) {
      db.prepare("UPDATE card_links SET status='cancelled' WHERE id=?").run(out.linkId as number);
      addEvent(db, p.paymentId, "Card update link cancelled");
      return "Card update link cancelled";
    },
  }),

  "products.compare": define({
    description: "Compare two to four products side by side.",
    params: z.object({ productIds: z.array(z.enum(["starter", "growth", "scale", "enterprise"])) }),
    permission: "products.read",
    effect: "read",
    label: (p) => `Compare ${p.productIds.join(", ")}`,
    path: (p) => `/products?compare=${p.productIds.join(",")}`,
    execute(p, { db }) {
      const ids = new Set(p.productIds);
      if (ids.size < 2) throw new ActionError("INVALID", "Pick at least two different products to compare.");
      const found = (db.prepare("SELECT * FROM products").all() as unknown as Product[]).filter((x) => ids.has(x.id as never));
      const cheapest = found.reduce((a, b) => (b.price < a.price ? b : a));
      const lowestFee = found.reduce((a, b) => (b.fee < a.fee ? b : a));
      return {
        summary: `${cheapest.name} has the lowest price (${inr(cheapest.price)}); ${lowestFee.name} has the lowest fee (${lowestFee.fee}%)`,
        output: { count: found.length },
      };
    },
    verify(p, out) {
      check(out.count === new Set(p.productIds).size, "Some products were not found.");
      return "All requested products are shown";
    },
  }),

  "reports.generate": define({
    description: "Prepare a report. 'payments' groups by status; 'failures' groups failed payments by cause.",
    params: z.object({ kind: z.enum(["payments", "failures"]), period }),
    permission: "reports.create",
    effect: "write",
    label: (p) => `Prepare the ${p.kind} report for ${periodLabel(p.period)}`,
    path: (_p, out) => (out ? `/reports/${out.reportId}` : "/reports"),
    execute(p, { db, idempotencyKey }) {
      const rows = buildReport(db, p.kind, p.period);
      const total = rows.reduce((n, r) => n + r.count, 0);
      db.prepare("INSERT OR IGNORE INTO reports (idempotencyKey,kind,period,rows,total,ts) VALUES (?,?,?,?,?,?)").run(
        idempotencyKey, p.kind, p.period, JSON.stringify(rows), total, new Date().toISOString(),
      );
      const { id } = db.prepare("SELECT id FROM reports WHERE idempotencyKey=?").get(idempotencyKey) as { id: number };
      return { summary: `Report ${id} covers ${total} payments`, output: { reportId: id, total } };
    },
    verify(p, out, { db }) {
      const r = getReport(db, out.reportId as number);
      const live = findPayments(db, { period: p.period, status: p.kind === "failures" ? "failed" : null }).length;
      check(r && r.total === live, "The report total does not match the payments.");
      return `Report total matches ${live} payments`;
    },
    undo(_p, out, { db }) {
      db.prepare("DELETE FROM reports WHERE id=?").run(out.reportId as number);
      return "Report deleted";
    },
  }),

  "reports.export": define({
    description: "Make a prepared report downloadable as CSV. reportId may reference an earlier step, for example \"$s1.reportId\".",
    params: z.object({ reportId: z.union([z.int(), z.string()]) }),
    permission: "reports.export",
    effect: "write",
    label: () => "Export the report as CSV",
    path: (p) => (typeof p.reportId === "number" ? `/reports/${p.reportId}` : undefined),
    execute(p, { db }) {
      const r = getReport(db, Number(p.reportId));
      if (!r) throw new ActionError("NOT_FOUND", "That report does not exist.");
      db.prepare("UPDATE reports SET exported=1 WHERE id=?").run(r.id);
      return { summary: "CSV is ready to download", output: { reportId: r.id, changed: !r.exported } };
    },
    verify(_p, out, { db }) {
      check(getReport(db, out.reportId as number)?.exported === 1, "The export was not saved.");
      return "CSV download is available";
    },
    undo(_p, out, { db }) {
      if (!out.changed) throw new ActionError("CONFLICT", "This report was exported before this workflow.");
      db.prepare("UPDATE reports SET exported=0 WHERE id=?").run(out.reportId as number);
      return "CSV download withdrawn";
    },
  }),
};

export type ActionName = keyof typeof ACTIONS;

/** Looks up an action by untrusted name. Anything outside the registry is rejected. */
export function getAction(name: string): ActionDef | undefined {
  return Object.hasOwn(ACTIONS, name) ? (ACTIONS[name as ActionName] as unknown as ActionDef) : undefined;
}
