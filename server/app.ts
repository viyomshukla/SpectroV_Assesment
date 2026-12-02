import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { Run, User } from "../shared/types.ts";
import { getReport, listReports } from "./actions.ts";
import { listAudit, record, verifyChain } from "./audit.ts";
import type { Db } from "./db.ts";
import { RequestError, type Engine } from "./engine.ts";
import { customers, diagnose, eventsOf, findPayments, getPayment } from "./payments.ts";
import { PERIODS } from "./period.ts";
import { can, getUser, permissionsOf } from "./permissions.ts";
import { groqConfigured } from "./planner/groq.ts";

const COOKIE = "wi_session";

const Intent = z.object({ text: z.string().trim().min(1).max(500), path: z.string().max(300) });
const Filter = z.object({
  status: z.enum(["captured", "failed", "refunded", "partially_refunded"]).optional(),
  period: z.enum(PERIODS).optional(),
  customer: z.string().max(100).optional(),
});

export function createApp(db: Db, engine: Engine, dist?: string) {
  const app = express();
  // Demo sign-in: a random session per browser, no passwords. Not for production use.
  const sessions = new Map<string, string>();

  app.disable("x-powered-by");
  app.use(express.json({ limit: "20kb" }));
  // Responses depend on who is signed in, so a proxy or CDN must never store them.
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store, no-transform");
    next();
  });

  const sessionId = (req: Request) =>
    req.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

  const signedIn = (req: Request): User => {
    const userId = sessions.get(sessionId(req) ?? "");
    const user = userId && getUser(db, userId);
    if (!user) throw new RequestError(401, "Your session has ended. Reload the page.");
    return user;
  };

  const requires = (user: User, permission: Parameters<typeof can>[1]) => {
    if (!can(user, permission)) throw new RequestError(403, `Your role (${user.role}) does not have ${permission}.`);
  };

  app.get("/api/users", (_req, res) => {
    res.json(db.prepare("SELECT * FROM users").all());
  });

  app.post("/api/session", (req, res) => {
    const { userId } = z.object({ userId: z.string() }).parse(req.body);
    if (!getUser(db, userId)) throw new RequestError(404, "Unknown user.");
    sessions.delete(sessionId(req) ?? "");
    const id = randomUUID();
    sessions.set(id, userId);
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production" }).status(204).end();
  });

  app.get("/api/me", (req, res) => {
    const user = signedIn(req);
    res.json({ user, permissions: permissionsOf(user), planner: groqConfigured() ? "groq" : "rules" });
  });

  // ---- Workflows ----

  app.get("/api/runs", (req, res) => {
    res.json(engine.list(signedIn(req)));
  });

  app.post("/api/runs", async (req, res) => {
    const user = signedIn(req);
    const body = Intent.parse(req.body);
    res.status(201).json(await engine.submit(user, body.text, body.path));
  });

  app.post("/api/runs/:id/approve", (req, res) => {
    res.json(engine.approve(signedIn(req), req.params.id));
  });

  app.post("/api/runs/:id/cancel", (req, res) => {
    res.json(engine.cancel(signedIn(req), req.params.id));
  });

  app.post("/api/runs/:id/answer", (req, res) => {
    const { optionId } = z.object({ optionId: z.string() }).parse(req.body);
    res.json(engine.answer(signedIn(req), req.params.id, optionId));
  });

  app.post("/api/runs/:id/steps/:stepId/undo", (req, res) => {
    res.json(engine.undo(signedIn(req), req.params.id, req.params.stepId));
  });

  app.get("/api/stream", (req, res) => {
    const user = signedIn(req);
    res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    res.write(": connected\n\n");
    const send = (run: Run) => {
      if (run.userId === user.id) res.write(`data: ${JSON.stringify(run)}\n\n`);
    };
    engine.on("run", send);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      engine.off("run", send);
      clearInterval(ping);
    });
  });

  // ---- Application data ----

  app.get("/api/payments", (req, res) => {
    requires(signedIn(req), "payments.read");
    const rows = findPayments(db, Filter.parse(req.query));
    res.json({ customers: customers(db), payments: rows.map((p) => ({ ...p, diagnosis: diagnose(db, p) })) });
  });

  app.get("/api/payments/:id", (req, res) => {
    requires(signedIn(req), "payments.read");
    const p = getPayment(db, Number(req.params.id));
    if (!p) throw new RequestError(404, "Payment not found.");
    res.json({
      payment: p,
      events: eventsOf(db, p.id),
      diagnosis: diagnose(db, p),
      refunds: db.prepare("SELECT id, amount, status, ts FROM refunds WHERE paymentId=? ORDER BY id").all(p.id),
    });
  });

  app.get("/api/products", (req, res) => {
    requires(signedIn(req), "products.read");
    res.json(db.prepare("SELECT * FROM products").all());
  });

  app.get("/api/reports", (req, res) => {
    requires(signedIn(req), "reports.create");
    res.json(listReports(db));
  });

  app.get("/api/reports/:id", (req, res) => {
    requires(signedIn(req), "reports.create");
    const r = getReport(db, Number(req.params.id));
    if (!r) throw new RequestError(404, "Report not found.");
    res.json(r);
  });

  app.get("/api/reports/:id/csv", (req, res) => {
    requires(signedIn(req), "reports.export");
    const r = getReport(db, Number(req.params.id));
    if (!r?.exported) throw new RequestError(404, "This report has not been exported.");
    const lines = r.rows.map((x) => `${x.group},${x.count},${(x.amount / 100).toFixed(2)}`);
    res.attachment(`report-${r.id}.csv`).type("text/csv").send(["group,count,amount_inr", ...lines].join("\n"));
  });

  app.get("/api/audit", (req, res) => {
    const user = signedIn(req);
    const all = can(user, "audit.readAll");
    res.json({ scope: all ? "all" : "own", entries: listAudit(db, all ? undefined : user.id), chain: verifyChain(db) });
  });

  // ---- Failure simulation, for demonstrating recovery ----

  app.get("/api/gateways", (req, res) => {
    signedIn(req);
    res.json(db.prepare("SELECT * FROM gateways").all());
  });

  app.post("/api/gateways/:name", (req, res) => {
    const user = signedIn(req);
    if (user.role !== "manager") throw new RequestError(403, "Only a manager can simulate an outage.");
    const { up } = z.object({ up: z.boolean() }).parse(req.body);
    const { changes } = db.prepare("UPDATE gateways SET up=? WHERE name=?").run(up ? 1 : 0, req.params.name);
    if (!changes) throw new RequestError(404, "Unknown gateway.");
    record(db, { userId: user.id, event: "simulation.gateway", detail: { gateway: req.params.name, up } });
    res.status(204).end();
  });

  app.use("/api", () => {
    throw new RequestError(404, "Not found.");
  });

  if (dist && existsSync(dist)) {
    app.use(express.static(dist));
    app.use((_req, res) => res.sendFile(path.join(dist, "index.html")));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof RequestError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof z.ZodError) return void res.status(400).json({ error: "The request is not valid." });
    const status = (err as { status?: number }).status;
    if (status && status < 500) return void res.status(status).json({ error: "The request is not valid." });
    console.error(err);
    res.status(500).json({ error: "Something went wrong." });
  });

  return app;
}
