import type { DatabaseSync } from "node:sqlite";

const CUSTOMERS = ["Asha Traders", "Blue Finch Studio", "Coral Foods", "Delta Fitness", "Evergreen Books"];
const PRICES = [["Starter", 149900], ["Growth", 499900], ["Scale", 1200000]] as const;

/** Demo data is dated relative to today, so "today" and "last month" have rows right after a reset. */
export function seed(db: DatabaseSync): void {
  const user = db.prepare("INSERT INTO users VALUES (?,?,?)");
  user.run("u_viewer", "Viewer (demo)", "viewer");
  user.run("u_support", "Support agent (demo)", "support");
  user.run("u_manager", "Manager (demo)", "manager");

  const product = db.prepare("INSERT INTO products VALUES (?,?,?,?,?,?,?)");
  product.run("starter", "Starter", 149900, 2.4, 3, 500, "Email");
  product.run("growth", "Growth", 499900, 2.0, 2, 5000, "Chat");
  product.run("scale", "Scale", 1200000, 1.6, 1, 50000, "Phone");
  product.run("enterprise", "Enterprise", 4500000, 1.2, 1, 1000000, "Dedicated manager");

  const gateway = db.prepare("INSERT INTO gateways VALUES (?,1)");
  gateway.run("NovaPay");
  gateway.run("AxisRoute");

  const pay = db.prepare("INSERT INTO payments VALUES (?,?,?,?,?,?,?,?,0,?)");
  const event = db.prepare("INSERT INTO events (paymentId, ts, message) VALUES (?,?,?)");

  const at = (daysAgo: number, hour: number) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour);
    // Never in the future, even when seeding just after midnight.
    return new Date(Math.min(d.getTime(), Date.now())).toISOString();
  };

  for (let i = 0; i < 120; i++) {
    const [name, price] = PRICES[(i * 7 + (i >> 3)) % 3]!;
    const code = i % 9 === 4 ? "gateway_timeout" : i % 13 === 6 ? "insufficient_funds" : null;
    const ts = at(62 - Math.floor(i / 2), 9 + (i % 9));
    const id = 4600 + i;
    const customer = CUSTOMERS[(i * 3 + (i >> 2)) % CUSTOMERS.length]!;
    pay.run(id, customer, name, price, i % 3 ? "card" : "upi", "NovaPay", code ? "failed" : "captured", code, ts);
    event.run(id, ts, code ? `NovaPay reported ${code}` : "NovaPay captured the payment");
  }

  const pinned: [number, string, string, number, string | null, number, string[]][] = [
    [4815, "Asha Traders", "Starter", 149900, null, 1, ["NovaPay captured the payment"]],
    [4816, "Coral Foods", "Scale", 1200000, null, 1, ["NovaPay captured the payment"]],
    [4821, "Blue Finch Studio", "Growth", 499900, "gateway_timeout", 0, [
      "Payment sent to NovaPay",
      "NovaPay did not respond within 30 seconds",
      "Payment marked failed; nothing was charged",
    ]],
    [4822, "Delta Fitness", "Starter", 149900, "expired_card", 0, [
      "Payment sent to NovaPay",
      "Issuer declined: card expired",
      "Payment marked failed",
    ]],
    [4823, "Evergreen Books", "Growth", 499900, "insufficient_funds", 0, [
      "Payment sent to NovaPay",
      "Issuer declined: insufficient funds",
      "Payment marked failed",
    ]],
    [4824, "Coral Foods", "Scale", 1200000, "risk_blocked", 0, [
      "Risk engine scored this payment 91/100",
      "Blocked before reaching NovaPay",
    ]],
  ];
  for (const [id, customer, name, amount, code, days, messages] of pinned) {
    const ts = at(days, 10);
    pay.run(id, customer, name, amount, "card", "NovaPay", code ? "failed" : "captured", code, ts);
    for (const m of messages) event.run(id, ts, m);
  }
}
