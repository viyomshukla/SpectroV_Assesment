export type Role = "viewer" | "support" | "manager";

export type Permission =
  | "payments.read"
  | "payments.flag"
  | "payments.retry"
  | "payments.refund"
  | "products.read"
  | "reports.create"
  | "reports.export"
  | "audit.readAll";

export interface User {
  id: string;
  name: string;
  role: Role;
}

export type StepStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "denied"
  | "skipped"
  | "replaced"
  | "undone";

export type RunStatus =
  | "awaiting_approval"
  | "running"
  | "needs_input"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled"
  | "rejected"
  | "interrupted";

/** What a planner proposes. Params may hold references such as "$s1.reportId". */
export interface ProposedStep {
  action: string;
  params: Record<string, unknown>;
}

export interface Step extends ProposedStep {
  id: string;
  label: string;
  effect: "read" | "write";
  reversible: boolean;
  status: StepStatus;
  attempts: number;
  /** Reason the permission check blocks this step, if it does. */
  denial?: string;
  path?: string;
  summary?: string;
  verification?: string;
  error?: string;
  recovery: string[];
  output?: Record<string, unknown>;
}

export interface Question {
  text: string;
  options: { id: string; label: string; steps: ProposedStep[] }[];
}

export interface Run {
  id: string;
  userId: string;
  text: string;
  intent: string;
  planner: string;
  status: RunStatus;
  steps: Step[];
  /** Steps the optimizer removed because another step already covers them. */
  removed: string[];
  question?: Question;
  message?: string;
  createdAt: string;
}

export interface AuditEntry {
  id: number;
  ts: string;
  runId: string | null;
  stepId: string | null;
  userId: string;
  event: string;
  detail: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface Payment {
  id: number;
  customer: string;
  product: string;
  amount: number;
  method: string;
  gateway: string;
  status: "captured" | "failed" | "refunded" | "partially_refunded";
  failureCode: string | null;
  flagged: number;
  createdAt: string;
}

export interface Diagnosis {
  code: string;
  cause: string;
  evidence: string[];
  retryable: boolean;
  advice: string;
}

export interface Product {
  id: string;
  name: string;
  price: number;
  fee: number;
  settlementDays: number;
  maxTransactions: number;
  support: string;
}

export interface ReportRow {
  group: string;
  count: number;
  amount: number;
}

export interface Report {
  id: number;
  kind: string;
  period: string;
  rows: ReportRow[];
  total: number;
  exported: number;
  ts: string;
}
