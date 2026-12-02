import type { Run, RunStatus, Step } from "../../shared/types.ts";
import { when, words } from "./api.ts";
import { Icon, type IconName } from "./Icon.tsx";

const EXAMPLES: [IconName, string][] = [
  ["payments", "Find why #4821 failed and retry it"],
  ["search", "Investigate today's failed transactions"],
  ["products", "Compare Starter, Growth and Scale"],
  ["reports", "Prepare a report using last month's data and export it"],
  ["swap", "Retry #4822"],
  ["undo", "Refund #4816"],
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

const MARK: Partial<Record<Step["status"], IconName>> = {
  succeeded: "check", failed: "alert", denied: "block", skipped: "minus", replaced: "swap", undone: "undo",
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
          <p className="muted">State a goal and the app builds and runs the steps here. Try one:</p>
          <ul className="examples">
            {EXAMPLES.map(([icon, goal]) => (
              <li key={goal}>
                <button disabled={busy} onClick={() => onTry(goal)}><Icon name={icon} />{goal}</button>
              </li>
            ))}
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
  const done = run.steps.filter((s) => s.status === "succeeded").length;
  return (
    <section>
      <div className="row">
        <h2>Workflow</h2>
        <button className="link" onClick={onNew}>New goal</button>
      </div>
      <div className="summary">
        <p className="goal">{run.text}</p>
        <div className="row">
          <span className={`status ${run.status}`} role="status">{statusLabel(run)}</span>
          {run.steps.length > 0 && <span className="muted small">{done} of {run.steps.length} completed</span>}
        </div>
        {run.planner && <p className="muted small">Parsed by {run.planner === "groq" ? "Groq" : "built-in rules"}</p>}
        {run.message && <p>{run.message}</p>}
      </div>

      <ol className="steps">
        {run.steps.map((s) => (
          <li key={s.id} className={s.status}>
            <span className="mark" aria-hidden>{MARK[s.status] && <Icon name={MARK[s.status]!} size={14} />}</span>
            <div>
              <div className="row">
                <strong>{s.label}</strong>
                {s.effect === "write" && <span className={s.reversible ? "tag" : "tag permanent"}>{s.reversible ? "Can undo" : "Permanent"}</span>}
              </div>
              <span className="sr">{words(s.status)}</span>
              {s.denial && <p className="deny">{s.denial}</p>}
              {s.recovery.map((r, i) => <p key={i} className="recover">{r}</p>)}
              {s.status === "failed" && s.error && <p className="deny">{s.error}</p>}
              {s.summary && s.status !== "running" && <p>{s.summary}</p>}
              {s.verification && <p className="verified"><Icon name="check" size={14} /> Verified: {s.verification}</p>}
              {s.status === "succeeded" && s.reversible && run.status !== "running" && s.output?.changed !== false && (
                <button className="link small" disabled={busy} onClick={() => onAction(run, `steps/${s.id}/undo`)}>Undo</button>
              )}
            </div>
          </li>
        ))}
      </ol>

      {run.removed.length > 0 && <p className="muted small">Shortened: removed {run.removed.join("; ")}.</p>}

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
      {open && <button className="link small" disabled={busy} onClick={() => onAction(run, "cancel")}>Cancel workflow</button>}
    </section>
  );
}
