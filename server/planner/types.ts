import type { ProposedStep, Question } from "../../shared/types.ts";

export interface PlanContext {
  /** Route the user is looking at, so "this payment" can be resolved. */
  path: string;
  customers: string[];
}

export type Plan =
  | { kind: "plan"; intent: string; steps: ProposedStep[] }
  | { kind: "clarify"; intent: string; question: Question }
  | { kind: "unsupported"; message: string };

export interface Planned {
  planner: string;
  plan: Plan;
  /** Why the preferred planner was not used, when it was not. */
  fallbackReason?: string;
}

export type Planner = (text: string, ctx: PlanContext) => Promise<Planned>;
