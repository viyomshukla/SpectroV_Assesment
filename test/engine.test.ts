import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIONS } from "../server/actions.ts";
import { listAudit, verifyChain } from "../server/audit.ts";
import { openDb } from "../server/db.ts";
import { Engine, RequestError } from "../server/engine.ts";
import { getPayment } from "../server/payments.ts";
import { range } from "../server/period.ts";
import { getUser } from "../server/permissions.ts";
import { planWithRules } from "../server/planner/rules.ts";
import type { Planner } from "../server/planner/types.ts";
import type { ProposedStep, Run } from "../shared/types.ts";

const rules: Planner = async (text, ctx) => ({ planner: "rules", plan: planWithRules(text, ctx) });

function setup(plan: Planner = rules) {
  const db = openDb(":memory:");
  const engine = new Engine(db, plan);
  const user = (role: string) => getUser(db, `u_${role}`)!;
  const settled = (run: Run) =>
    new Promise<Run>((resolve) => {
      const check = () => (run.status === "running" ? setTimeout(check, 2) : resolve(run));
      check();
    });
  const submit = async (role: string, text: string, path = "/payments") => settled(await engine.submit(user(role), text, path));
  const approve = (role: string, run: Run) => settled(engine.approve(user(role), run.id));
  const answer = (role: string, run: Run, option: string) => settled(engine.answer(user(role), run.id, option));
  const charges = () => (db.prepare("SELECT COUNT(*) n FROM charges").get() as { n: number }).n;
  return { db, engine, user, submit, approve, answer, charges };
}

const proposing = (...steps: ProposedStep[]): Planner => async () => ({ planner: "test", plan: { kind: "plan", intent: "test", steps } });
const plan = (text: string, path = "/payments") => {
  const p = planWithRules(text, { path, customers: ["Coral Foods"] });
  return p.kind === "plan" ? p.steps : p.kind;
};

test("intent: the three goals from the brief become actions", () => {
  assert.deepEqual(plan("Find why payment 4821 failed and retry it"), [
    { action: "payments.diagnose", params: { paymentId: 4821 } },
    { action: "payments.retry", params: { paymentId: 4821, gateway: null } },
  ]);
  assert.deepEqual(plan("Compare Starter, Growth and Scale"), [
    { action: "products.compare", params: { productIds: ["starter", "growth", "scale"] } },
  ]);
  assert.deepEqual(plan("Prepare a report using last month's data and export it"), [
    { action: "reports.generate", params: { kind: "payments", period: "last_month" } },
    { action: "reports.export", params: { reportId: "$s1.reportId" } },
  ]);
});

test("intent: negation, context, amounts and filters", () => {
  assert.deepEqual(plan("why did #4821 fail, but don't retry it"), [{ action: "payments.diagnose", params: { paymentId: 4821 } }]);
  assert.deepEqual(plan("why did this payment fail", "/payments/4822"), [{ action: "payments.diagnose", params: { paymentId: 4822 } }]);
  assert.deepEqual(plan("refund ₹1,200 of #4815"), [{ action: "payments.refund", params: { paymentId: 4815, amountRupees: 1200 } }]);
  assert.deepEqual(plan("show failed payments for coral foods this month"), [
    { action: "payments.search", params: { status: "failed", period: "this_month", customer: "Coral Foods" } },
  ]);
  assert.deepEqual(plan("Investigate today's failed transactions"), [{ action: "payments.analyzeFailures", params: { period: "today" } }]);
});

test("intent: a write without a payment number is never guessed", () => {
  assert.equal(plan("retry the failed payment"), "unsupported");
  assert.equal(plan("refund it"), "unsupported");
  assert.equal(plan("sing me a song"), "unsupported");
});

test("last month covers the whole previous month, across a year boundary", () => {
  const r = range("last_month", new Date(2026, 0, 15));
  assert.equal(r.from, new Date(2025, 11, 1).toISOString());
  assert.equal(r.to, new Date(2026, 0, 1).toISOString());
});

test("reads run immediately; writes wait for approval", async () => {
  const t = setup();
  assert.equal((await t.submit("viewer", "show failed payments")).status, "succeeded");
  const run = await t.submit("manager", "retry #4821");
  assert.equal(run.status, "awaiting_approval");
  assert.equal(getPayment(t.db, 4821)!.status, "failed");
  await t.approve("manager", run);
  assert.equal(run.status, "succeeded");
  assert.equal(getPayment(t.db, 4821)!.status, "captured");
  assert.equal(t.charges(), 1);
});

test("permissions: permitted steps run, the denied one does not", async () => {
  const t = setup();
  const run = await t.submit("support", "why did #4821 fail and retry it");
  assert.deepEqual(run.steps.map((s) => s.status), ["succeeded", "denied"]);
  assert.equal(run.status, "partial");
  assert.equal(getPayment(t.db, 4821)!.status, "failed");
});

test("permissions: refund limit applies to the role", async () => {
  const t = setup();
  const run = await t.submit("support", "refund #4816");
  assert.equal(run.steps[0]!.status, "denied");
  assert.match(run.steps[0]!.denial!, /manager/);
});

test("permissions: a role lost after approval is enforced at execution", async () => {
  const t = setup();
  const run = await t.submit("manager", "retry #4821");
  t.db.prepare("UPDATE users SET role='viewer' WHERE id='u_manager'").run();
  await t.approve("manager", run);
  assert.equal(run.steps[0]!.status, "denied");
  assert.equal(t.charges(), 0);
});

test("one user cannot approve another user's workflow", async () => {
  const t = setup();
  const run = await t.submit("manager", "retry #4821");
  assert.throws(() => t.engine.approve(t.user("support"), run.id), (e) => e instanceof RequestError && e.status === 404);
});

test("recovery: an outage switches gateway and charges once", async () => {
  const t = setup();
  t.db.prepare("UPDATE gateways SET up=0 WHERE name='NovaPay'").run();
  const run = await t.submit("manager", "retry #4821");
  await t.approve("manager", run);
  assert.equal(run.status, "succeeded");
  assert.equal(run.steps[0]!.attempts, 3);
  assert.equal(run.steps[0]!.recovery.length, 2);
  assert.equal(getPayment(t.db, 4821)!.gateway, "AxisRoute");
  assert.equal(t.charges(), 1);
});

test("recovery: both gateways down asks instead of charging", async () => {
  const t = setup();
  t.db.prepare("UPDATE gateways SET up=0").run();
  const run = await t.submit("manager", "retry #4821");
  await t.approve("manager", run);
  assert.equal(run.status, "needs_input");
  await t.answer("manager", run, "flag");
  assert.equal(run.status, "succeeded");
  assert.deepEqual(run.steps.map((s) => s.status), ["replaced", "succeeded"]);
  assert.equal(getPayment(t.db, 4821)!.flagged, 1);
  assert.equal(t.charges(), 0);
});

test("recovery: an expired card asks, and stopping charges nothing", async () => {
  const t = setup();
  const run = await t.submit("manager", "retry #4822");
  await t.approve("manager", run);
  assert.equal(run.status, "needs_input");
  assert.deepEqual(run.question!.options.map((o) => o.id), ["card", "flag", "stop"]);
  await t.answer("manager", run, "stop");
  assert.equal(run.status, "failed");
  assert.equal(t.charges(), 0);
});

test("a captured payment is not charged again", async () => {
  const t = setup();
  const run = await t.submit("manager", "retry #4815");
  await t.approve("manager", run);
  assert.equal(run.status, "failed");
  assert.equal(t.charges(), 0);
});

test("repeating a charge with the same key does not charge twice", () => {
  const t = setup();
  const ctx = { db: t.db, user: t.user("manager"), idempotencyKey: "same" };
  const p = { paymentId: 4821, gateway: null };
  ACTIONS["payments.retry"].execute(p, ctx);
  ACTIONS["payments.retry"].execute(p, ctx);
  assert.equal(t.charges(), 1);
});

test("refund: too much asks, the rest can be refunded, and it can be undone", async () => {
  const t = setup();
  const run = await t.submit("manager", "refund ₹99999 of #4815");
  await t.approve("manager", run);
  assert.equal(run.status, "needs_input");
  await t.answer("manager", run, "rest");
  assert.equal(getPayment(t.db, 4815)!.status, "refunded");
  t.engine.undo(t.user("manager"), run.id, run.steps[1]!.id);
  assert.equal(getPayment(t.db, 4815)!.status, "captured");
  assert.throws(() => t.engine.undo(t.user("manager"), run.id, run.steps[1]!.id), RequestError);
});

test("report: later steps use earlier output, and the total is verified", async () => {
  const t = setup();
  const run = await t.submit("manager", "prepare last month's report and export it");
  await t.approve("manager", run);
  assert.equal(run.status, "succeeded");
  assert.match(run.steps[0]!.verification!, /matches/);
  assert.equal(run.steps[1]!.path, `/reports/${run.steps[0]!.output!.reportId}`);
});

test("shortest workflow: covered and repeated steps are removed", async () => {
  const open = { action: "payments.open", params: { paymentId: 4821 } };
  const diagnose = { action: "payments.diagnose", params: { paymentId: 4821 } };
  const run = await setup(proposing(open, diagnose, diagnose)).submit("viewer", "x");
  assert.deepEqual(run.steps.map((s) => s.action), ["payments.diagnose"]);
  assert.equal(run.removed.length, 2);
});

test("a planner cannot introduce unknown actions or bad parameters", async () => {
  for (const step of [
    { action: "payments.deleteAll", params: {} },
    { action: "toString", params: {} },
    { action: "payments.refund", params: { paymentId: "4815; DROP TABLE payments", amountRupees: null } },
  ]) {
    assert.equal((await setup(proposing(step)).submit("manager", "x")).status, "rejected");
  }
});

test("cancelling before approval changes nothing", async () => {
  const t = setup();
  const run = await t.submit("manager", "retry #4821");
  t.engine.cancel(t.user("manager"), run.id);
  assert.equal(run.status, "cancelled");
  assert.throws(() => t.engine.approve(t.user("manager"), run.id), RequestError);
  assert.equal(t.charges(), 0);
});

test("a run left active by a stopped server is marked interrupted", async () => {
  const t = setup();
  const run = await t.submit("viewer", "show failed payments");
  t.db.prepare("UPDATE runs SET doc=? WHERE id=?").run(JSON.stringify({ ...run, status: "running" }), run.id);
  assert.equal(new Engine(t.db, rules).list(t.user("viewer"))[0]!.status, "interrupted");
});

test("audit: the trail is complete and tampering is detected", async () => {
  const t = setup();
  const run = await t.submit("manager", "retry #4821");
  await t.approve("manager", run);
  const events = listAudit(t.db).map((e) => e.event).reverse();
  assert.deepEqual(events, [
    "intent.received", "workflow.built", "approval.requested", "workflow.approved",
    "workflow.started", "step.started", "step.verified", "workflow.finished",
  ]);
  assert.equal(verifyChain(t.db).ok, true);
  t.db.prepare("UPDATE audit SET detail='{}' WHERE id=2").run();
  assert.deepEqual(verifyChain(t.db), { ok: false, entries: 8, brokenAt: 2 });
});
