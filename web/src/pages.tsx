import type { ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { AuditEntry, Diagnosis, Payment, Product, Report } from "../../shared/types.ts";
import { inr, useData, when, words } from "./api.ts";

type Listed = Payment & { diagnosis: Diagnosis | null };

function Page({ title, error, loading, children }: { title: string; error?: string; loading: boolean; children: ReactNode }) {
  return (
    <>
      <h1>{title}</h1>
      {error ? <p className="error" role="alert">{error}</p> : loading ? <p className="muted">Loading…</p> : children}
    </>
  );
}

const Status = ({ value }: { value: string }) => <span className={`pill ${value}`}>{words(value)}</span>;

export function PaymentsPage({ version }: { version: number }) {
  const [q, setQ] = useSearchParams();
  const query = new URLSearchParams(["status", "period", "customer"].flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : [])));
  const { data, error } = useData<{ customers: string[]; payments: Listed[] }>(`/payments?${query}`, version);
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(q);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("analyze");
    setQ(next);
  };
  const select = (key: string, label: string, options: string[]) => (
    <label>
      {label}
      <select value={q.get(key) ?? ""} onChange={(e) => set(key, e.target.value)}>
        <option value="">All</option>
        {options.map((o) => <option key={o} value={o}>{words(o)}</option>)}
      </select>
    </label>
  );
  const groups = Map.groupBy(data?.payments ?? [], (p) => p.diagnosis?.cause ?? "Other");

  return (
    <Page title="Payments" error={error} loading={!data}>
      <div className="filters">
        {select("status", "Status", ["captured", "failed", "refunded", "partially_refunded"])}
        {select("period", "Period", ["today", "yesterday", "last_7_days", "this_month", "last_month"])}
        {select("customer", "Customer", data?.customers ?? [])}
        <span className="muted">{data?.payments.length} payments</span>
      </div>
      {q.get("analyze")
        ? [...groups].map(([cause, rows]) => (
            <section key={cause} className="card">
              <h2>{cause}</h2>
              <p>{rows[0]!.diagnosis?.advice}</p>
              <PaymentTable rows={rows} />
            </section>
          ))
        : <PaymentTable rows={data?.payments ?? []} />}
      {data?.payments.length === 0 && <p className="muted">No payments match these filters.</p>}
    </Page>
  );
}

function PaymentTable({ rows }: { rows: Listed[] }) {
  if (!rows.length) return null;
  return (
    <div className="scroll">
      <table>
        <thead><tr><th>Payment</th><th>Customer</th><th>Product</th><th className="num">Amount</th><th>Status</th><th>When</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td><Link to={`/payments/${p.id}`}>#{p.id}</Link>{p.flagged ? <span className="tag">Flagged</span> : null}</td>
              <td>{p.customer}</td>
              <td>{p.product}</td>
              <td className="num">{inr(p.amount)}</td>
              <td><Status value={p.status} /></td>
              <td>{when(p.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Detail {
  payment: Payment;
  events: { ts: string; message: string }[];
  diagnosis: Diagnosis | null;
  refunds: { id: number; amount: number; status: string; ts: string }[];
}

export function PaymentPage({ version }: { version: number }) {
  const { id } = useParams();
  const [q] = useSearchParams();
  const { data, error } = useData<Detail>(`/payments/${id}`, version);
  const p = data?.payment;
  return (
    <Page title={`Payment #${id}`} error={error} loading={!data}>
      {p && data && (
        <>
          <dl className="facts">
            <div><dt>Amount</dt><dd>{inr(p.amount)}</dd></div>
            <div><dt>Status</dt><dd><Status value={p.status} /></dd></div>
            <div><dt>Customer</dt><dd>{p.customer}</dd></div>
            <div><dt>Product</dt><dd>{p.product}</dd></div>
            <div><dt>Gateway</dt><dd>{p.gateway}</dd></div>
            <div><dt>Review</dt><dd>{p.flagged ? "Flagged" : "Not flagged"}</dd></div>
          </dl>
          {q.get("diagnose") && data.diagnosis && (
            <section className="card focus">
              <h2>{data.diagnosis.cause}</h2>
              <p>{data.diagnosis.advice}</p>
              <h3>Evidence</h3>
              <ul>{data.diagnosis.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </section>
          )}
          {data.refunds.length > 0 && (
            <section className="card">
              <h2>Refunds</h2>
              <ul>{data.refunds.map((r) => <li key={r.id}>{inr(r.amount)}, {r.status}, {when(r.ts)}</li>)}</ul>
            </section>
          )}
          <section className="card">
            <h2>Events</h2>
            <ul className="events">{data.events.map((e, i) => <li key={i}><time>{when(e.ts)}</time> {e.message}</li>)}</ul>
          </section>
        </>
      )}
    </Page>
  );
}

const PRODUCT_ROWS: [string, (p: Product) => string][] = [
  ["Monthly price", (p) => inr(p.price)],
  ["Transaction fee", (p) => `${p.fee}%`],
  ["Settlement", (p) => `${p.settlementDays} day${p.settlementDays === 1 ? "" : "s"}`],
  ["Monthly transactions", (p) => p.maxTransactions.toLocaleString("en-IN")],
  ["Support", (p) => p.support],
];

export function ProductsPage({ version }: { version: number }) {
  const [q] = useSearchParams();
  const ids = q.get("compare")?.split(",");
  const { data, error } = useData<Product[]>("/products", version);
  const shown = (data ?? []).filter((p) => !ids || ids.includes(p.id)).sort((a, b) => a.price - b.price);
  return (
    <Page title={ids ? "Compare products" : "Products"} error={error} loading={!data}>
      <div className="scroll">
        <table className="compare">
          <thead><tr><td />{shown.map((p) => <th key={p.id} scope="col">{p.name}</th>)}</tr></thead>
          <tbody>
            {PRODUCT_ROWS.map(([label, value]) => (
              <tr key={label}><th scope="row">{label}</th>{shown.map((p) => <td key={p.id}>{value(p)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {ids && <p><Link to="/products">Show all products</Link></p>}
    </Page>
  );
}

export function ReportsPage({ version }: { version: number }) {
  const { data, error } = useData<Report[]>("/reports", version);
  return (
    <Page title="Reports" error={error} loading={!data}>
      {data?.length === 0 && <p className="muted">No reports yet. Try the goal “prepare last month's report”.</p>}
      <ul>
        {data?.map((r) => (
          <li key={r.id}><Link to={`/reports/${r.id}`}>Report {r.id}: {r.kind}, {words(r.period)}</Link> <span className="muted">{when(r.ts)}</span></li>
        ))}
      </ul>
    </Page>
  );
}

export function ReportPage({ version, canExport }: { version: number; canExport: boolean }) {
  const { id } = useParams();
  const { data, error } = useData<Report>(`/reports/${id}`, version);
  return (
    <Page title={`Report ${id}`} error={error} loading={!data}>
      {data && (
        <>
          <p>{data.kind === "failures" ? "Failed payments by cause" : "Payments by status"}, {words(data.period)}. Prepared {when(data.ts)}.</p>
          <table>
            <thead><tr><th>{data.kind === "failures" ? "Cause" : "Status"}</th><th className="num">Payments</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {data.rows.map((r) => <tr key={r.group}><td>{words(r.group)}</td><td className="num">{r.count}</td><td className="num">{inr(r.amount)}</td></tr>)}
            </tbody>
            <tfoot><tr><th>Total</th><td className="num">{data.total}</td><td className="num">{inr(data.rows.reduce((n, r) => n + r.amount, 0))}</td></tr></tfoot>
          </table>
          {data.exported === 1 && canExport && <p><a className="button" href={`/api/reports/${data.id}/csv`}>Download CSV</a></p>}
        </>
      )}
    </Page>
  );
}

export function AuditPage({ version }: { version: number }) {
  const { data, error } = useData<{ scope: string; entries: AuditEntry[]; chain: { ok: boolean; entries: number; brokenAt?: number } }>("/audit", version);
  return (
    <Page title="Audit trail" error={error} loading={!data}>
      {data && (
        <>
          <p className={data.chain.ok ? "verified" : "deny"}>
            {data.chain.ok ? `Hash chain intact across ${data.chain.entries} entries.` : `Hash chain broken at entry ${data.chain.brokenAt}.`}
            {data.scope === "own" && " Showing your own activity."}
          </p>
          <div className="scroll">
            <table className="audit">
              <thead><tr><th>#</th><th>When</th><th>User</th><th>Event</th><th>Step</th><th>Detail</th></tr></thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.id}>
                    <td className="num">{e.id}</td><td>{when(e.ts)}</td><td>{e.userId.replace("u_", "")}</td>
                    <td>{e.event}</td><td>{e.stepId}</td><td><code>{JSON.stringify(e.detail)}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Page>
  );
}
