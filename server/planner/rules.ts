import type { ProposedStep } from "../../shared/types.ts";
import type { Period } from "../period.ts";
import type { Plan, PlanContext } from "./types.ts";

const PERIOD_WORDS: [RegExp, Period][] = [
  [/\btoday(?:'s)?\b/, "today"],
  [/\byesterday(?:'s)?\b/, "yesterday"],
  [/\b(?:last|past) (?:7|seven) days\b|\b(?:last|this|past) week(?:'s)?\b/, "last_7_days"],
  [/\bthis month(?:'s)?\b/, "this_month"],
  [/\b(?:last|previous) month(?:'s)?\b/, "last_month"],
];

const PRODUCTS = ["starter", "growth", "scale", "enterprise"] as const;

const VERBS = {
  why: /\b(?:why|cause|reason|diagnos\w*|investigat\w*)\b/,
  retry: /\b(?:retry|re-try|retrying|charge (?:it |them )?again)\b/,
  refund: /\brefund(?:ing)?\b/,
  flag: /\bflag(?:ging)?\b/,
  card: /\bcard[- ]update\b|\bupdate (?:their|the|his|her) card\b|\bnew card\b/,
  compare: /\b(?:compare|comparison|versus|vs)\b/,
  report: /\breport\b/,
  export: /\b(?:export|download|csv)\b/,
  open: /\bopen\b/,
  list: /\b(?:show|list|find|see|view|display|search|get)\b/,
};
type Verb = keyof typeof VERBS;

/** True when the request tells us not to do this, as in "don't retry it". */
function negated(text: string, verb: RegExp): boolean {
  return new RegExp(`\\b(?:don'?t|do not|without|never|not to|no)\\s+(?:\\w+\\s+){0,2}?(?:${verb.source})`).test(text);
}

function paymentIds(text: string): number[] {
  const withoutMoney = text.replace(/(?:₹|\brs\.?|\binr)\s*[\d,]+(?:\.\d+)?|[\d,]+(?:\.\d+)?\s*(?:rupees|rs\b|inr\b)/g, " ");
  return [...new Set([...withoutMoney.matchAll(/#\s*(\d+)\b|\bpayments?\s+(?:id\s+)?(\d+)\b|\b(\d{4,})\b/g)].map((m) => Number(m[1] ?? m[2] ?? m[3])))];
}

function rupees(text: string): number | null {
  const m = text.match(/(?:₹|\brs\.?|\binr)\s*([\d,]+(?:\.\d+)?)|\b([\d,]+(?:\.\d+)?)\s*(?:rupees|rs\b|inr\b)/);
  return m ? Number((m[1] ?? m[2])!.replaceAll(",", "")) : null;
}

export function planWithRules(input: string, ctx: PlanContext): Plan {
  const text = input.toLowerCase().replaceAll("’", "'").trim();
  const has = (v: Verb) => VERBS[v].test(text) && !negated(text, VERBS[v]);
  const period = PERIOD_WORDS.find(([re]) => re.test(text))?.[1] ?? null;

  if (has("compare")) {
    const productIds = PRODUCTS.filter((p) => new RegExp(`\\b${p}\\b`).test(text));
    if (productIds.length >= 2) {
      return { kind: "plan", intent: "Compare products", steps: [{ action: "products.compare", params: { productIds } }] };
    }
    const option = (id: string, label: string, ids: readonly string[]) => ({
      id, label, steps: [{ action: "products.compare", params: { productIds: [...ids] } }],
    });
    return {
      kind: "clarify",
      intent: "Compare products",
      question: {
        text: "Which products should be compared?",
        options: [
          option("three", "Starter, Growth and Scale", PRODUCTS.slice(0, 3)),
          option("all", "All four products", PRODUCTS),
        ],
      },
    };
  }

  if (has("report")) {
    const kind = /\bfail/.test(text) ? "failures" : "payments";
    const steps: ProposedStep[] = [{ action: "reports.generate", params: { kind, period: period ?? "last_month" } }];
    if (has("export")) steps.push({ action: "reports.export", params: { reportId: "$s1.reportId" } });
    return { kind: "plan", intent: "Prepare a report", steps };
  }

  let ids = paymentIds(text);
  const open = ctx.path.match(/^\/payments\/(\d+)/);
  if (!ids.length && open && /\b(?:this|it)\b/.test(text)) ids = [Number(open[1])];

  const writes: [Verb, string][] = [
    ["retry", "payments.retry"],
    ["refund", "payments.refund"],
    ["flag", "payments.flag"],
    ["card", "payments.requestCardUpdate"],
  ];
  const wanted = writes.filter(([v]) => has(v));
  const params = (action: string, paymentId: number): Record<string, unknown> =>
    action === "payments.retry" ? { paymentId, gateway: null }
    : action === "payments.refund" ? { paymentId, amountRupees: rupees(text) }
    : { paymentId };

  if (ids.length) {
    const steps: ProposedStep[] = [];
    for (const id of ids) {
      if (has("why")) steps.push({ action: "payments.diagnose", params: { paymentId: id } });
      for (const [, action] of wanted) steps.push({ action, params: params(action, id) });
      if (!has("why") && !wanted.length) steps.push({ action: "payments.open", params: { paymentId: id } });
    }
    const names = [has("why") && "Investigate", ...wanted.map(([v]) => v)].filter(Boolean).join(" and ");
    return { kind: "plan", intent: `${names || "Open"} ${ids.map((i) => `#${i}`).join(", ")}`, steps };
  }

  // A write must name its payment. Never guess which one to charge or refund.
  if (wanted.length) {
    return { kind: "unsupported", message: `Which payment? Add its number, for example "${wanted[0]![0]} #4821", or open the payment and say "this payment".` };
  }

  const failed = /\bfail(?:ed|ure|ures|ing)?\b/.test(text);
  const customer = ctx.customers.find((c) => text.includes(c.toLowerCase())) ?? null;

  if (has("why") && failed && (period || /\b(?:payments|transactions|failures)\b/.test(text))) {
    return {
      kind: "plan",
      intent: "Investigate failures",
      steps: [{ action: "payments.analyzeFailures", params: { period: period ?? "last_7_days" } }],
    };
  }
  if (has("why")) {
    return { kind: "unsupported", message: 'Which payment failed? Add its number, for example "why did #4821 fail", or ask about "today\'s failed payments".' };
  }

  const noun = /\b(?:payments?|transactions?)\b/.test(text);
  if (noun && (has("list") || failed || period || customer)) {
    const status = failed ? "failed"
      : /\bpartially refunded\b/.test(text) ? "partially_refunded"
      : /\brefunded\b/.test(text) ? "refunded"
      : /\b(?:captured|successful)\b/.test(text) ? "captured"
      : null;
    return { kind: "plan", intent: "Find payments", steps: [{ action: "payments.search", params: { status, period, customer } }] };
  }

  return {
    kind: "unsupported",
    message: 'I could not match that to an action. Try "why did #4821 fail and retry it", "compare starter, growth and scale", or "prepare last month\'s report and export it".',
  };
}
