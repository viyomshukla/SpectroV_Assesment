import { groqConfigured, planWithGroq } from "./groq.ts";
import { planWithRules } from "./rules.ts";
import type { Planner } from "./types.ts";

/** Uses Groq when a key is configured; otherwise, or on any failure, uses the rules. */
export const planner: Planner = async (text, ctx) => {
  if (groqConfigured()) {
    try {
      return { planner: "groq", plan: await planWithGroq(text, ctx) };
    } catch (e) {
      const fallbackReason = e instanceof Error ? e.message : String(e);
      return { planner: "rules", plan: planWithRules(text, ctx), fallbackReason };
    }
  }
  return { planner: "rules", plan: planWithRules(text, ctx) };
};
