import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import type { ProposedStep, Run, RunStatus, Step, User } from "../shared/types.ts";
import { ActionError, getAction, type Ctx } from "./actions.ts";
import { record } from "./audit.ts";
import type { Db } from "./db.ts";
import { customers } from "./payments.ts";
import { can, getUser } from "./permissions.ts";
import type { Planner } from "./planner/types.ts";

const MAX_STEPS = 12;
const MAX_ATTEMPTS = 3;

/** A request the caller should not have made; `status` is the HTTP status to return. */
export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Validation = { ok: true; steps: Step[]; removed: string[] } | { ok: false; reason: string };

/** Emits "run" with the changed Run after every state change. */
export class Engine extends EventEmitter {
  private readonly live = new Map<string, Run>();
  private readonly db: Db;
  private readonly plan: Planner;
  private readonly stepDelayMs: number;

  constructor(db: Db, plan: Planner, stepDelayMs = 0) {
    super();
    this.db = db;
    this.plan = plan;
    this.stepDelayMs = stepDelayMs;
    this.markInterrupted();
  }

  // ---- Requests ----

  async submit(user: User, text: string, path: string): Promise<Run> {
    const run: Run = {
      id: randomUUID(), userId: user.id, text, intent: "", planner: "", status: "running",
      steps: [], removed: [], createdAt: new Date().toISOString(),
    };
    this.live.set(run.id, run);
    this.audit(run, "intent.received", { text, path });

    const { planner, plan, fallbackReason } = await this.plan(text, { path, customers: customers(this.db) });
    run.planner = planner;
    if (fallbackReason) this.audit(run, "planner.fallback", { reason: fallbackReason });

    if (plan.kind === "unsupported") return this.reject(run, plan.message);
    run.intent = plan.intent;
    if (plan.kind === "clarify") {
      run.question = plan.question;
      this.setStatus(run, "needs_input", "clarification.requested", { question: plan.question.text });
      return run;
    }

    const v = this.validate(plan.steps, user, 1);
    if (!v.ok) return this.reject(run, v.reason);
    run.steps = v.steps;
    run.removed = v.removed;
    this.audit(run, "workflow.built", {
      planner, intent: run.intent, steps: v.steps.map((s) => ({ id: s.id, action: s.action, params: s.params, denial: s.denial })), removed: v.removed,
    });
    this.start(run);
    return run;
  }

  approve(user: User, runId: string): Run {
    const run = this.owned(user, runId);
    this.expect(run, "awaiting_approval");
    this.audit(run, "workflow.approved");
    this.launch(run);
    return run;
  }

  cancel(user: User, runId: string): Run {
    const run = this.owned(user, runId);
    this.expect(run, "awaiting_approval", "needs_input", "running");
    run.question = undefined;
    this.skipPending(run);
    this.setStatus(run, "cancelled", "workflow.cancelled");
    return run;
  }

  answer(user: User, runId: string, optionId: string): Run {
    const run = this.owned(user, runId);
    this.expect(run, "needs_input");
    const chosen = run.question?.options.find((o) => o.id === optionId);
    if (!chosen) throw new RequestError(400, "That option is not available.");
    const v = this.validate(chosen.steps, user, run.steps.length + 1);
    if (!v.ok) throw new RequestError(400, v.reason);

    run.question = undefined;
    this.audit(run, "clarification.answered", { optionId, label: chosen.label });
    const asked = run.steps.findIndex((s) => s.status === "failed");
    if (asked === -1) {
      // Asked before anything ran: the answer is the plan, so the usual approval rules apply.
      run.steps = v.steps;
      this.start(run);
      return run;
    }
    if (v.steps.length) {
      run.steps[asked]!.status = "replaced";
      run.steps.splice(asked + 1, 0, ...v.steps);
      // The option named exactly this action, so choosing it is the approval.
      this.launch(run);
    } else {
      this.finish(run);
    }
    return run;
  }

  undo(user: User, runId: string, stepId: string): Run {
    const run = this.owned(user, runId);
    const step = run.steps.find((s) => s.id === stepId);
    const def = step && getAction(step.action);
    if (!step || !def?.undo || step.status !== "succeeded") throw new RequestError(409, "This step cannot be undone.");
    if (run.status === "running") throw new RequestError(409, "Wait for the workflow to finish first.");
    const denial = this.denial(step, user);
    if (denial) {
      this.audit(run, "undo.denied", { reason: denial }, step.id);
      throw new RequestError(403, denial);
    }
    try {
      const params = def.params.parse(this.resolve(run, step.params));
      step.summary = def.undo(params, step.output ?? {}, this.ctx(run, step, user));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.audit(run, "undo.failed", { reason: message }, step.id);
      if (e instanceof ActionError) throw new RequestError(409, message);
      throw e;
    }
    step.status = "undone";
    step.verification = undefined;
    this.audit(run, "step.undone", { summary: step.summary }, step.id);
    this.save(run);
    return run;
  }

  list(user: User): Run[] {
    const rows = this.db.prepare("SELECT doc FROM runs WHERE userId=? ORDER BY createdAt DESC LIMIT 20").all(user.id) as { doc: string }[];
    return rows.map((r) => JSON.parse(r.doc) as Run);
  }

  // ---- Workflow construction ----

  private validate(proposed: ProposedStep[], user: User, firstId: number): Validation {
    if (proposed.length > MAX_STEPS) return { ok: false, reason: `That needs more than ${MAX_STEPS} steps. Try a smaller request.` };
    const steps: Step[] = [];
    for (const [i, p] of proposed.entries()) {
      const def = getAction(p.action);
      if (!def) return { ok: false, reason: `"${p.action}" is not an available action.` };
      const parsed = def.params.safeParse(p.params);
      if (!parsed.success) return { ok: false, reason: `"${p.action}" received invalid details.` };
      const step: Step = {
        id: `s${firstId + i}`, action: p.action, params: parsed.data, label: def.label(parsed.data),
        effect: def.effect, reversible: Boolean(def.undo), status: "pending", attempts: 0, recovery: [],
      };
      step.denial = this.denial(step, user);
      steps.push(step);
    }
    return { ok: true, ...shorten(steps) };
  }

  private denial(step: Step, user: User): string | undefined {
    const def = getAction(step.action)!;
    if (!can(user, def.permission)) return `Your role (${user.role}) does not have ${def.permission}.`;
    return def.policy?.(step.params, user, this.db);
  }

  // ---- Execution ----

  private start(run: Run): void {
    const needsApproval = run.steps.some((s) => s.effect === "write" && !s.denial);
    if (needsApproval) this.setStatus(run, "awaiting_approval", "approval.requested");
    else this.launch(run);
  }

  private launch(run: Run): void {
    this.setStatus(run, "running", "workflow.started");
    void this.execute(run).catch((e) => {
      console.error(e);
      for (const s of run.steps) if (s.status === "running") s.status = "failed";
      this.skipPending(run);
      run.message = "Something went wrong inside the app. Steps already completed are listed above.";
      this.setStatus(run, "failed", "workflow.crashed", { error: String(e) });
    });
  }

  private async execute(run: Run): Promise<void> {
    for (;;) {
      const step = run.steps.find((s) => s.status === "pending");
      if (!step) return this.finish(run);

      // Role and limits are read again here: the plan may have been approved some time ago.
      const user = getUser(this.db, run.userId);
      step.denial = user ? this.denial(step, user) : "The user no longer exists.";
      if (!user || step.denial) {
        step.status = "denied";
        this.audit(run, "step.denied", { action: step.action, reason: step.denial }, step.id);
        return this.finish(run);
      }

      step.status = "running";
      this.audit(run, "step.started", { action: step.action, params: step.params }, step.id);
      this.save(run);
      const outcome = await this.runStep(run, step, user);
      if (outcome === "cancelled") return;
      this.save(run);
      if (outcome === "ask") return;
      if (outcome === "failed") return this.finish(run);
    }
  }

  private async runStep(run: Run, step: Step, user: User): Promise<"ok" | "failed" | "ask" | "cancelled"> {
    const def = getAction(step.action)!;
    const ctx = this.ctx(run, step, user);
    for (;;) {
      await sleep(this.stepDelayMs);
      if (run.status !== "running") {
        step.status = "skipped";
        this.save(run);
        return "cancelled";
      }
      step.attempts++;
      let params: Record<string, unknown> | undefined;
      try {
        params = def.params.parse(this.resolve(run, step.params));
        const { summary, output } = def.execute(params, ctx);
        step.output = output;
        step.verification = def.verify(params, output, ctx);
        step.summary = summary;
        step.path = def.path?.(params, output);
        step.status = "succeeded";
        step.error = undefined;
        this.audit(run, "step.verified", { summary, verification: step.verification, output }, step.id);
        return "ok";
      } catch (e) {
        if (!(e instanceof ActionError)) throw e;
        step.error = e.message;
        step.path = params && def.path?.(params);
        this.audit(run, "step.failed", { code: e.code, message: e.message, attempt: step.attempts }, step.id);
        const r = params && def.recover?.(e, params, step.attempts, ctx);
        if (r?.kind === "retry" && step.attempts < MAX_ATTEMPTS) {
          if (r.params) step.params = r.params;
          step.recovery.push(r.note);
          this.audit(run, "step.recovering", { note: r.note, params: step.params }, step.id);
          this.save(run);
          continue;
        }
        step.status = "failed";
        if (r?.kind === "ask") {
          run.question = r.question;
          this.setStatus(run, "needs_input", "clarification.requested", { question: r.question.text });
          return "ask";
        }
        return "failed";
      }
    }
  }

  private finish(run: Run): void {
    this.skipPending(run);
    const done = run.steps.some((s) => s.status === "succeeded");
    const blocked = run.steps.some((s) => s.status === "failed" || s.status === "denied");
    const status: RunStatus = !blocked ? "succeeded" : done ? "partial" : "failed";
    this.setStatus(run, status, "workflow.finished");
  }

  // ---- Helpers ----

  /** Replaces "$s1.key" with that step's output. */
  private resolve(run: Run, params: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(params).map(([k, v]) => {
        const ref = typeof v === "string" && v.match(/^\$(s\d+)\.(\w+)$/);
        if (!ref) return [k, v];
        const value = run.steps.find((s) => s.id === ref[1] && s.status === "succeeded")?.output?.[ref[2]!];
        if (value === undefined) throw new ActionError("MISSING_INPUT", "An earlier step did not produce the value this step needs.");
        return [k, value];
      }),
    );
  }

  private ctx(run: Run, step: Step, user: User): Ctx {
    return { db: this.db, user, idempotencyKey: `${run.id}:${step.id}` };
  }

  private skipPending(run: Run): void {
    for (const s of run.steps) if (s.status === "pending") s.status = "skipped";
  }

  private reject(run: Run, message: string): Run {
    run.message = message;
    this.setStatus(run, "rejected", "intent.rejected", { message });
    return run;
  }

  private owned(user: User, runId: string): Run {
    let run = this.live.get(runId);
    if (!run) {
      const row = this.db.prepare("SELECT doc FROM runs WHERE id=?").get(runId) as { doc: string } | undefined;
      if (row) {
        run = JSON.parse(row.doc) as Run;
        this.live.set(runId, run);
      }
    }
    // Same answer for "missing" and "someone else's", so ids cannot be probed.
    if (!run || run.userId !== user.id) throw new RequestError(404, "Workflow not found.");
    return run;
  }

  private expect(run: Run, ...allowed: RunStatus[]): void {
    if (!allowed.includes(run.status)) throw new RequestError(409, `This workflow is ${run.status.replace("_", " ")}.`);
  }

  private setStatus(run: Run, status: RunStatus, event: string, detail: Record<string, unknown> = {}): void {
    run.status = status;
    this.audit(run, event, { ...detail, status });
    this.save(run);
  }

  private audit(run: Run, event: string, detail: Record<string, unknown> = {}, stepId?: string): void {
    record(this.db, { runId: run.id, stepId, userId: run.userId, event, detail });
  }

  private save(run: Run): void {
    this.db
      .prepare("INSERT INTO runs VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc")
      .run(run.id, run.userId, run.createdAt, JSON.stringify(run));
    this.emit("run", run);
  }

  /** A run that was mid-flight when the server stopped must not look active. */
  private markInterrupted(): void {
    for (const { doc } of this.db.prepare("SELECT doc FROM runs").all() as { doc: string }[]) {
      const run = JSON.parse(doc) as Run;
      if (run.status !== "running") continue;
      for (const s of run.steps) if (s.status === "running") s.status = "failed";
      this.skipPending(run);
      run.message = "The server stopped during this workflow. Check the last step before trying again.";
      this.setStatus(run, "interrupted", "workflow.interrupted");
    }
  }
}

/** Drops steps that another step already covers, leaving the shortest equivalent workflow. */
function shorten(steps: Step[]): { steps: Step[]; removed: string[] } {
  const removed: string[] = [];
  const seen = new Set<string>();
  const kept = steps.filter((s) => {
    const key = JSON.stringify([s.action, s.params]);
    const duplicate = seen.has(key);
    seen.add(key);
    const covered =
      s.action === "payments.open" &&
      steps.some((o) => o !== s && o.action !== "payments.open" && o.params.paymentId === s.params.paymentId);
    if (duplicate || covered) removed.push(s.label);
    return !duplicate && !covered;
  });
  return { steps: kept, removed };
}
