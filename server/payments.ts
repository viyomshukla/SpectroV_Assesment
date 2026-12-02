import type { Diagnosis, Payment } from "../shared/types.ts";
import type { Db } from "./db.ts";
import { range, type Period } from "./period.ts";

export interface PaymentFilter {
  status?: string | null;
  period?: Period | null;
  customer?: string | null;
}

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 });
export const inr = (paise: number) => money.format(paise / 100);

export function findPayments(db: Db, f: PaymentFilter): Payment[] {
  const where: string[] = [];
  const args: string[] = [];
  if (f.status) {
    where.push("status=?");
    args.push(f.status);
  }
  if (f.customer) {
    where.push("customer=?");
    args.push(f.customer);
  }
  if (f.period) {
    const r = range(f.period);
    where.push("createdAt>=? AND createdAt<?");
    args.push(r.from, r.to);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return db
    .prepare(`SELECT * FROM payments ${clause} ORDER BY createdAt DESC, id DESC`)
    .all(...args) as unknown as Payment[];
}

export function getPayment(db: Db, id: number): Payment | undefined {
  return db.prepare("SELECT * FROM payments WHERE id=?").get(id) as unknown as Payment | undefined;
}

export function customers(db: Db): string[] {
  return (db.prepare("SELECT DISTINCT customer FROM payments ORDER BY customer").all() as { customer: string }[]).map(
    (r) => r.customer,
  );
}

export function refundedTotal(db: Db, id: number): number {
  const row = db
    .prepare("SELECT COALESCE(SUM(amount),0) n FROM refunds WHERE paymentId=? AND status='pending'")
    .get(id) as { n: number };
  return row.n;
}

export function eventsOf(db: Db, id: number): { ts: string; message: string }[] {
  return db.prepare("SELECT ts, message FROM events WHERE paymentId=? ORDER BY id").all(id) as {
    ts: string;
    message: string;
  }[];
}

export function addEvent(db: Db, id: number, message: string): void {
  db.prepare("INSERT INTO events (paymentId, ts, message) VALUES (?,?,?)").run(id, new Date().toISOString(), message);
}

const CAUSES: Record<string, Omit<Diagnosis, "code" | "evidence">> = {
  gateway_timeout: {
    cause: "The gateway did not respond in time.",
    retryable: true,
    advice: "Safe to retry: nothing was charged.",
  },
  expired_card: {
    cause: "The customer's card has expired.",
    retryable: false,
    advice: "Ask the customer for a new card. A retry would be declined again.",
  },
  insufficient_funds: {
    cause: "The customer's account had insufficient funds.",
    retryable: false,
    advice: "Contact the customer before charging again.",
  },
  risk_blocked: {
    cause: "The risk engine blocked the payment.",
    retryable: false,
    advice: "Flag it for manual review.",
  },
};

export function diagnose(db: Db, p: Payment): Diagnosis | null {
  if (p.status !== "failed" || !p.failureCode) return null;
  const known = CAUSES[p.failureCode] ?? {
    cause: `Unrecognised failure: ${p.failureCode}`,
    retryable: false,
    advice: "Flag it for manual review.",
  };
  return { code: p.failureCode, evidence: eventsOf(db, p.id).map((e) => e.message), ...known };
}
