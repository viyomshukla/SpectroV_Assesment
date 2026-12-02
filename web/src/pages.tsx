import type { ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { AuditEntry, Diagnosis, Payment, Product, Report } from "../../shared/types.ts";
import { inr, inrCompact, sentence, useData, when, words } from "./api.ts";
import { Icon } from "./Icon.tsx";

type Listed = Payment & { diagnosis: Diagnosis | null };

interface PageProps {
  title: string;
  intro?: string;
  back?: [to: string, label: string];
  error?: string;
  loading: boolean;
  children: ReactNode;
}

function Page({ title, intro, back, error, loading, children }: PageProps) {
  return (
    <>
      {back && <Link className="back" to={back[0]}>{back[1]}</Link>}
      <h1>{title}</h1>
      {intro && <p className="intro">{intro}</p>}
      {error ? <p className="error" role="alert">{error}</p> : loading ? <p className="muted">Loading…</p> : children}
    </>
  );
}

const payments = (n: number) => `${n} ${n === 1 ? "payment" : "payments"}`;

const Status = ({ value }: { value: string }) => <span className={`pill ${value}`}>{sentence(value)}</span>;

const initials = (name: string) => name.split(" ").map((w) => w[0]).slice(0, 2).join("");

const Customer = ({ name }: { name: string }) => (
  <span className="customer"><span className="avatar" aria-hidden>{initials(name)}</span>{name}</span>
);

/** Headline figures for the current period and customer, whatever status the list is filtered to. */
function Figures({ rows }: { rows: Payment[] }) {
  const failed = rows.filter((p) => p.status === "failed");
  const paid = rows.filter((p) => p.status !== "failed");
  const sum = (list: Payment[]) => list.reduce((n, p) => n + p.amount, 0);
  const tiles: [label: string, value: string, note: string][] = [
    ["Captured before refunds", inrCompact(sum(paid)), payments(paid.length)],
    ["Success rate", rows.length ? `${((paid.length / rows.length) * 100).toFixed(1)}%` : "–", `of ${payments(rows.length)}`],
    ["Failed amount", inrCompact(sum(failed)), payments(failed.length)],
    ["Flagged for review", String(rows.filter((p) => p.flagged).length), `of ${payments(rows.length)}`],
  ];
  return (
    <dl className="figures">
      {tiles.map(([label, value, note]) => (
        <div key={label}><dt>{label}</dt><dd>{value}<small>{note}</small></dd></div>
      ))}
    </dl>
  );
}

export function PaymentsPage({ version }: { version: number }) {
  const [q, setQ] = useSearchParams();
  const pick = (...keys: string[]) => new URLSearchParams(keys.flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : [])));
  const { data, error } = useData<{ customers: string[]; payments: Listed[] }>(`/payments?${pick("status", "period", "customer")}`, version);
  const all = useData<{ payments: Listed[] }>(`/payments?${pick("period", "customer")}`, version);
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
        {options.map((o) => <option key={o} value={o}>{key === "customer" ? o : sentence(o)}</option>)}
      </select>
    </label>
  );
  const groups = Map.groupBy(data?.payments ?? [], (p) => p.diagnosis?.cause ?? "Other");
  const count = data?.payments.length ?? 0;

  return (
    <Page title="Payments" intro="Monitor transactions, investigate failures and recover revenue." error={error} loading={!data}>
      <div className="filters">
        {select("period", "Period", ["today", "yesterday", "last_7_days", "this_month", "last_month"])}
        {select("customer", "Customer", data?.customers ?? [])}
        {select("status", "Status", ["captured", "failed", "refunded", "partially_refunded"])}
        <span className="muted small">{payments(count)} listed</span>
      </div>
      {all.data && <Figures rows={all.data.payments} />}
      {q.get("analyze")
        ? [...groups].map(([cause, rows]) => (
            <section key={cause} className="card cause">
              <div className="row"><h2>{cause}</h2><span className="tag">{payments(rows.length)}</span></div>
              <p className="muted">{rows[0]!.diagnosis?.advice}</p>
              <PaymentTable rows={rows} />
            </section>
          ))
        : count > 0 && <section className="card flush"><PaymentTable rows={data?.payments ?? []} /></section>}
      {count === 0 && <p className="card empty">No payments match these filters.</p>}
    </Page>
  );
}

function PaymentTable({ rows }: { rows: Listed[] }) {
  return (
    <div className="scroll">
      <table>
        <thead><tr><th>Payment</th><th>Customer</th><th>Product</th><th>Status</th><th>Date</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td><Link className="id" to={`/payments/${p.id}`}>#{p.id}</Link>{p.flagged ? <span className="tag permanent">Flagged</span> : null}</td>
              <td><Customer name={p.customer} /></td>
              <td>{p.product}</td>
              <td><Status value={p.status} /></td>
              <td className="muted nowrap">{when(p.createdAt)}</td>
              <td className="num strong">{inr(p.amount)}</td>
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
    <Page title={`Payment #${id}`} back={["/payments", "Payments"]} error={error} loading={!data}>
      {p && data && (
        <>
          <section className="card hero">
            <div className="amount"><strong>{inr(p.amount)}</strong><Status value={p.status} />{p.flagged ? <span className="tag permanent">Flagged for review</span> : null}</div>
            <dl className="facts">
              <div><dt>Customer</dt><dd><Customer name={p.customer} /></dd></div>
              <div><dt>Product</dt><dd>{p.product}</dd></div>
              <div><dt>Method</dt><dd>{p.method === "upi" ? "UPI" : sentence(p.method)}</dd></div>
              <div><dt>Gateway</dt><dd>{p.gateway}</dd></div>
              <div><dt>Created</dt><dd>{when(p.createdAt)}</dd></div>
            </dl>
          </section>
          {q.get("diagnose") && data.diagnosis && (
            <section className="card focus">
              <h3>Root cause</h3>
              <h2>{data.diagnosis.cause}</h2>
              <p>{data.diagnosis.advice}</p>
              <p className="muted small">Based on {data.diagnosis.evidence.length} recorded {data.diagnosis.evidence.length === 1 ? "event" : "events"}, listed under Activity.</p>
            </section>
          )}
          {data.refunds.length > 0 && (
            <section className="card">
              <h2>Refunds</h2>
              <ul className="plain">
                {data.refunds.map((r) => <li key={r.id}><span className="strong">{inr(r.amount)}</span><Status value={r.status} /><span className="muted">{when(r.ts)}</span></li>)}
              </ul>
            </section>
          )}
          <section className="card">
            <h2>Activity</h2>
            <ol className="events">{data.events.map((e, i) => <li key={i}>{e.message}<time>{when(e.ts)}</time></li>)}</ol>
          </section>
        </>
      )}
    </Page>
  );
}

interface ProductRow {
  label: string;
  value: (p: Product) => string;
  /** Lower is better unless negated; rows without a score have no best value. */
  score?: (p: Product) => number;
  best?: string;
}

const PRODUCT_ROWS: ProductRow[] = [
  { label: "Monthly price", value: (p) => inr(p.price), score: (p) => p.price, best: "Lowest" },
  { label: "Transaction fee", value: (p) => `${p.fee}%`, score: (p) => p.fee, best: "Lowest" },
  { label: "Settlement", value: (p) => `${p.settlementDays} day${p.settlementDays === 1 ? "" : "s"}`, score: (p) => p.settlementDays, best: "Fastest" },
  { label: "Monthly transactions", value: (p) => p.maxTransactions.toLocaleString("en-IN"), score: (p) => -p.maxTransactions, best: "Highest" },
  { label: "Support", value: (p) => p.support },
];

export function ProductsPage({ version }: { version: number }) {
  const [q] = useSearchParams();
  const ids = q.get("compare")?.split(",");
  const { data, error } = useData<Product[]>("/products", version);
  const shown = (data ?? []).filter((p) => !ids || ids.includes(p.id)).sort((a, b) => a.price - b.price);
  return (
    <Page title={ids ? "Compare products" : "Products"} intro={ids ? "The best value in each row is marked." : "Plans available to customers."} error={error} loading={!data}>
      <section className="card flush">
        <div className="scroll">
          <table className="compare">
            <thead><tr><td />{shown.map((p) => <th key={p.id} scope="col">{p.name}</th>)}</tr></thead>
            <tbody>
              {PRODUCT_ROWS.map((r) => {
                const top = ids && r.score ? Math.min(...shown.map(r.score)) : undefined;
                return (
                  <tr key={r.label}>
                    <th scope="row">{r.label}</th>
                    {shown.map((p) => {
                      const best = r.score?.(p) === top && top !== undefined;
                      return <td key={p.id} className={best ? "best" : undefined}>{r.value(p)}{best && <span className="tag good">{r.best}</span>}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {ids && <p><Link to="/products">Show all products</Link></p>}
    </Page>
  );
}

export function ReportsPage({ version }: { version: number }) {
  const { data, error } = useData<Report[]>("/reports", version);
  return (
    <Page title="Reports" intro="Prepared from payment records and checked against them." error={error} loading={!data}>
      {data?.length === 0 && <p className="card empty">No reports yet. Try the goal “prepare last month's report”.</p>}
      {data && data.length > 0 && (
        <section className="card flush">
          <div className="scroll">
            <table>
              <thead><tr><th>Report</th><th>Contents</th><th>Period</th><th>Prepared</th><th>CSV</th><th className="num">Payments</th></tr></thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.id}>
                    <td><Link className="id" to={`/reports/${r.id}`}>Report {r.id}</Link></td>
                    <td>{r.kind === "failures" ? "Failures by cause" : "Payments by status"}</td>
                    <td>{sentence(r.period)}</td>
                    <td className="muted">{when(r.ts)}</td>
                    <td>{r.exported ? "Exported" : "Not exported"}</td>
                    <td className="num">{r.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </Page>
  );
}

export function ReportPage({ version, canExport }: { version: number; canExport: boolean }) {
  const { id } = useParams();
  const { data, error } = useData<Report>(`/reports/${id}`, version);
  return (
    <Page
      title={`Report ${id}`}
      back={["/reports", "Reports"]}
      intro={data && `${data.kind === "failures" ? "Failed payments by cause" : "Payments by status"}, ${words(data.period)}. Prepared ${when(data.ts)}.`}
      error={error}
      loading={!data}
    >
      {data && (
        <>
          <section className="card flush">
            <div className="scroll">
              <table>
                <thead><tr><th>{data.kind === "failures" ? "Cause" : "Status"}</th><th className="num">Payments</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => <tr key={r.group}><td>{data.kind === "failures" ? sentence(r.group) : <Status value={r.group} />}</td><td className="num">{r.count}</td><td className="num">{inr(r.amount)}</td></tr>)}
                </tbody>
                <tfoot><tr><th>Total</th><td className="num">{data.total}</td><td className="num">{inr(data.rows.reduce((n, r) => n + r.amount, 0))}</td></tr></tfoot>
              </table>
            </div>
          </section>
          {data.exported === 1 && canExport && <p><a className="button" href={`/api/reports/${data.id}/csv`}>Download CSV</a></p>}
        </>
      )}
    </Page>
  );
}

/** The most useful line of an audit entry; the full record stays one click away. */
function auditSummary(d: Record<string, unknown>): string {
  for (const key of ["summary", "reason", "message", "question", "note", "text", "label", "intent", "gateway", "action", "status"]) {
    if (typeof d[key] === "string") return key === "status" ? sentence(d[key]) : d[key];
  }
  return "";
}

const auditTone = (event: string) =>
  /denied|failed|crashed|rejected|interrupted/.test(event) ? "failed"
  : /verified|approved/.test(event) ? "captured"
  : /recovering|requested|fallback|undone|cancelled|simulation/.test(event) ? "refunded"
  : "";

export function AuditPage({ version }: { version: number }) {
  const { data, error } = useData<{ scope: string; entries: AuditEntry[]; chain: { ok: boolean; entries: number; brokenAt?: number } }>("/audit", version);
  return (
    <Page title="Audit trail" intro={data && (data.scope === "own" ? "Your own activity." : "Activity from every user.")} error={error} loading={!data}>
      {data && (
        <>
          <p className={data.chain.ok ? "chain verified" : "chain deny"}>
            <Icon name={data.chain.ok ? "audit" : "alert"} />
            {data.chain.ok ? `Hash chain intact across ${data.chain.entries} entries.` : `Hash chain broken at entry ${data.chain.brokenAt}.`}
          </p>
          <section className="card flush">
            <div className="scroll">
              <table className="audit">
                <thead><tr><th>#</th><th>Event</th><th>Details</th><th>User</th><th>Step</th><th>When</th></tr></thead>
                <tbody>
                  {data.entries.map((e) => (
                    <tr key={e.id}>
                      <td className="muted">{e.id}</td>
                      <td><span className={`pill ${auditTone(e.event)}`}>{sentence(e.event.replaceAll(".", " "))}</span></td>
                      <td>
                        {auditSummary(e.detail)}
                        <details><summary>Full record</summary><code>{JSON.stringify(e.detail)}</code><code>Hash {e.hash}</code></details>
                      </td>
                      <td>{sentence(e.userId.replace("u_", ""))}</td>
                      <td className="muted">{e.stepId}</td>
                      <td className="muted nowrap">{when(e.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </Page>
  );
}
