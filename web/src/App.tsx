import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import type { Permission, Run, User } from "../../shared/types.ts";
import { api } from "./api.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { AuditPage, PaymentPage, PaymentsPage, ProductsPage, ReportPage, ReportsPage } from "./pages.tsx";
import { WorkflowPanel } from "./WorkflowPanel.tsx";

interface Me {
  user: User;
  permissions: Permission[];
  planner: string;
}

const NAV: [string, string, IconName][] = [
  ["/payments", "Payments", "payments"],
  ["/products", "Products", "products"],
  ["/reports", "Reports", "reports"],
  ["/audit", "Audit trail", "audit"],
];

export function App() {
  const [users, setUsers] = useState<User[]>([]);
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  const [waking, setWaking] = useState(false);

  const signIn = useCallback(async (userId: string) => {
    try {
      await api("/session", { userId });
      setMe(await api<Me>("/me"));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    const boot = async () => {
      // A free host sleeps when idle and takes about a minute to wake.
      for (let attempt = 1; !stopped; attempt++) {
        try {
          const found = await api<User[]>("/users");
          if (stopped) return;
          setUsers(found);
          // Resume the current demo user, or start as the manager.
          await api<Me>("/me").then(setMe, () => signIn("u_manager"));
          return;
        } catch (e) {
          if (attempt === 40) return setError((e as Error).message);
          setWaking(true);
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    void boot();
    return () => {
      stopped = true;
    };
  }, [signIn]);

  if (error) return <p className="boot" role="alert">{error} Check that the API is running, then reload.</p>;
  if (!me) return <p className="boot" role="status">{waking ? "Starting the demo server. This can take about a minute…" : "Loading…"}</p>;
  return <Console key={me.user.id} me={me} users={users} onSwitch={signIn} />;
}

function Console({ me, users, onSwitch }: { me: Me; users: User[]; onSwitch: (id: string) => void }) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [activeId, setActiveId] = useState<string>();
  const [version, setVersion] = useState(0);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef(new Set<string>());
  const navigate = useNavigate();
  const location = useLocation();

  const upsert = useCallback((run: Run) => {
    setRuns((all) => [run, ...all.filter((r) => r.id !== run.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    const stream = new EventSource("/api/stream");
    // Also runs after a reconnect, to pick up changes missed while disconnected.
    stream.onopen = () => void api<Run[]>("/runs").then(setRuns, (e: Error) => setError(e.message));
    stream.onmessage = (e) => upsert(JSON.parse(e.data) as Run);
    return () => stream.close();
  }, [upsert]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The workflow drives the app: each finished step moves the interface to where its result lives.
  const active = runs.find((r) => r.id === activeId);
  useEffect(() => {
    if (!active) return;
    let target: string | undefined;
    for (const s of active.steps) {
      const key = `${active.id}:${s.id}:${s.status}`;
      if (!["succeeded", "failed"].includes(s.status) || shown.current.has(key)) continue;
      shown.current.add(key);
      target = s.path ?? target;
    }
    if (target) navigate(target);
  }, [active, navigate]);

  // Live updates can be blocked by a proxy, so a running workflow is also polled.
  const running = active?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void api<Run[]>("/runs").then((all) => {
      setRuns(all);
      setVersion((v) => v + 1);
    }, () => {}), 1500);
    return () => clearInterval(timer);
  }, [running]);

  const act = useCallback(async (request: () => Promise<Run>) => {
    setBusy(true);
    setError(undefined);
    try {
      const run = await request();
      // If a live update was newer than this reply, polling puts it right.
      upsert(run);
      setActiveId(run.id);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, [upsert]);

  const submit = async (goal: string) => {
    if (!goal.trim() || busy) return;
    const sent = await act(() => api<Run>("/runs", { text: goal, path: location.pathname }));
    if (sent) setText("");
  };

  const openRun = (run: Run) => {
    for (const s of run.steps) shown.current.add(`${run.id}:${s.id}:${s.status}`);
    setActiveId(run.id);
  };

  // The step that put this page on screen, if a workflow did.
  const here = location.pathname + location.search;
  const opener = active?.steps.findLast((s) => s.status === "succeeded" && s.path === here);

  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <div className="brand">
          <span className="logo"><Icon name="route" size={20} /></span>
          WebIntentOS
        </div>
        <div className="links">
          {NAV.map(([to, label, icon]) => <NavLink key={to} to={to}><Icon name={icon} />{label}</NavLink>)}
        </div>
        {me.user.role === "manager" && <Outage />}
        <p className="note">Demo environment. No real money moves.</p>
      </nav>

      <header className="top">
        <form className="intent" onSubmit={(e: FormEvent) => { e.preventDefault(); void submit(text); }}>
          <label htmlFor="goal" className="sr">What do you want to get done?</label>
          <div className="field">
            <Icon name="search" />
            <input
              id="goal"
              ref={input}
              value={text}
              maxLength={500}
              autoComplete="off"
              onChange={(e) => setText(e.target.value)}
              placeholder="State a goal, e.g. find why #4821 failed and retry it"
            />
            <kbd>Ctrl K</kbd>
          </div>
          <button className="primary" disabled={busy || !text.trim()}>{busy ? "Working…" : "Build workflow"}</button>
        </form>
        <label className="who">
          <span className="sr">Demo user</span>
          <span className="avatar" aria-hidden>{me.user.name[0]}</span>
          <select value={me.user.id} onChange={(e) => onSwitch(e.target.value)}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
      </header>

      <main>
        {error && <p className="error" role="alert">{error}</p>}
        {opener && <p className="via"><Icon name="route" size={16} /> Opened by your workflow: {opener.label}</p>}
        <Routes>
          <Route path="/payments" element={<PaymentsPage version={version} />} />
          <Route path="/payments/:id" element={<PaymentPage version={version} />} />
          <Route path="/products" element={<ProductsPage version={version} />} />
          <Route path="/reports" element={<ReportsPage version={version} />} />
          <Route path="/reports/:id" element={<ReportPage version={version} canExport={me.permissions.includes("reports.export")} />} />
          <Route path="/audit" element={<AuditPage version={version} />} />
          <Route path="*" element={<Navigate to="/payments" replace />} />
        </Routes>
      </main>

      <WorkflowPanel
        run={active}
        runs={runs}
        busy={busy}
        planner={me.planner}
        onTry={(goal) => void submit(goal)}
        onOpen={openRun}
        onNew={() => { setActiveId(undefined); input.current?.focus(); }}
        onAction={(run, path, body) => void act(() => api<Run>(`/runs/${run.id}/${path}`, body ?? {}))}
      />
    </div>
  );
}

/** Lets a manager simulate a gateway failure to demonstrate recovery. */
function Outage() {
  const [gateways, setGateways] = useState<{ name: string; up: number }[]>([]);
  const load = useCallback(() => void api<typeof gateways>("/gateways").then(setGateways, () => {}), []);
  useEffect(load, [load]);
  return (
    <fieldset className="outage">
      <legend>Simulate outage</legend>
      {gateways.map((g) => (
        <label key={g.name}>
          <span>{g.name}<small className={g.up ? "" : "down"}>{g.up ? "Operational" : "Down"}</small></span>
          <input type="checkbox" checked={!g.up} onChange={(e) => void api(`/gateways/${g.name}`, { up: !e.target.checked }).finally(load)} />
        </label>
      ))}
    </fieldset>
  );
}
