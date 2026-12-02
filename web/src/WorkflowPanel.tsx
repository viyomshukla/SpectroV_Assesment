import type { Run, RunStatus, Step } from "../../shared/types.ts";
import { when, words } from "./api.ts";

const EXAMPLES = [
  "Find why #4821 failed and retry it",
  "Investigate today's failed transactions",
  "Compare Starter, Growth and Scale",
  "Prepare a report using last month's data and export it",
  "Retry #4822",
  "Refund #4816",
];

const STATUS: Record<RunStatus, string> = {
  awaiting_approval: "Waiting for your approval",
  running: "Running",
  needs_input: "Needs your decision",
  succeeded: "Done and verified",
  partial: "Partly done",
  failed: "Not completed",
  cancelled: "Cancelled",
  rejected: "Not understood",
  interrupted: "Interrupted",
};

/** A finished run whose steps were replaced or undone must not read as if the original goal was met. */
function statusLabel(run: Run): string {
  if (run.status === "succeeded" && run.steps.some((s) => s.status === "undone")) return "Done, then undone";
  if (run.status === "succeeded" && run.steps.some((s) => s.status === "replaced")) return "Resolved another way";
  return STATUS[run.status];
}

const MARK: Record<Step["status"], string> = {
  pending: "", running: "", succeeded: "✓", failed: "!", denied: "⊘", skipped: "–", replaced: "↷", undone: "↶",
};

interface Props {
  run?: Run;
  runs: Run[];
  busy: boolean;
  planner: string;
  onTry(goal: string): void;
  onOpen(run: Run): void;
  onNew(): void;
  onAction(run: Run, path: string, body?: unknown): void;
}

export function WorkflowPanel({ run, runs, busy, planner, onTry, onOpen, onNew, onAction }: Props) {
  return (
    <aside className="panel" aria-label="Workflow">
      {run ? <Active run={run} busy={busy} onNew={onNew} onAction={onAction} /> : (
        <section>
          <h2>Workflow</h2>
          <p className="muted">State a goal and the app builds and runs the steps here.</p>
          <ul className="examples">
            {EXAMPLES.map((e) => <li key={e}><button disabled={busy} onClick={() => onTry(e)}>{e}</button></li>)}
          </ul>
        </section>
      )}
      {runs.length > 0 && (
        <section className="history">
          <h3>Action history</h3>
          <ul>
            {runs.slice(0, 8).map((r) => (
              <li key={r.id}>
                <button aria-current={r.id === run?.id} onClick={() => onOpen(r)}>
                  <span className={`dot ${r.status}`} aria-hidden />
                  <span>{r.text}</span>
                  <small>{statusLabel(r)} · {when(r.createdAt)}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="muted foot">Intent parser: {planner === "groq" ? "Groq, with rules as fallback" : "built-in rules"}</p>
    </aside>
  );
}

function Active({ run, busy, onNew, onAction }: Pick<Props, "busy" | "onNew" | "onAction"> & { run: Run }) {
  const open = ["awaiting_approval", "needs_input", "running"].includes(run.status);
  const irreversible = run.steps.some((s) => s.effect === "write" && !s.reversible && !s.denial);
  return (
    <section>
      <div className="row">
        <h2>Workflow</h2>
        <button className="link" onClick={onNew}>New goal</button>
      </div>
      <p className="goal">{run.text}</p>
      <p className={`status ${run.status}`} role="status">{statusLabel(run)}</p>
      {run.planner && <p className="muted">Parsed by {run.planner === "groq" ? "Groq" : "built-in rules"}</p>}
      {run.message && <p>{run.message}</p>}

      <ol className="steps">
        {run.steps.map((s) => (
          <li key={s.id} className={s.status}>
            <span className="mark" aria-hidden>{MARK[s.status]}</span>
            <div>
              <div className="row">
                <strong>{s.label}</strong>
                {s.effect === "write" && <span className="tag">{s.reversible ? "Can undo" : "Permanent"}</span>}
              </div>
              <span className="sr">{words(s.status)}</span>
              {s.denial && <p className="deny">{s.denial}</p>}
              {s.recovery.map((r, i) => <p key={i} className="recover">{r}</p>)}
              {s.status === "failed" && s.error && <p className="deny">{s.error}</p>}
              {s.summary && s.status !== "running" && <p>{s.summary}</p>}
              {s.verification && <p className="verified">Verified: {s.verification}</p>}
              {s.status === "succeeded" && s.reversible && run.status !== "running" && s.output?.changed !== false && (
                <button className="link" disabled={busy} onClick={() => onAction(run, `steps/${s.id}/undo`)}>Undo</button>
              )}
            </div>
          </li>
        ))}
      </ol>

      {run.removed.length > 0 && <p className="muted">Shortened: removed {run.removed.join("; ")}.</p>}

      {run.status === "awaiting_approval" && (
        <div className="decide">
          <p>{irreversible ? "This changes data and includes a permanent step." : "This changes data."} Run it?</p>
          <button className="primary" disabled={busy} onClick={() => onAction(run, "approve")}>Approve and run</button>
        </div>
      )}
      {run.status === "needs_input" && run.question && (
        <div className="decide">
          <p>{run.question.text}</p>
          {run.question.options.map((o) => (
            <button key={o.id} disabled={busy} onClick={() => onAction(run, "answer", { optionId: o.id })}>{o.label}</button>
          ))}
        </div>
      )}
      {open && <button className="link" disabled={busy} onClick={() => onAction(run, "cancel")}>Cancel workflow</button>}
    </section>
  );
}
