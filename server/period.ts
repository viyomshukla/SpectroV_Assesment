export const PERIODS = ["today", "yesterday", "last_7_days", "this_month", "last_month"] as const;
export type Period = (typeof PERIODS)[number];

/** Half-open [from, to) range in the server's local time zone. */
export function range(period: Period, now = new Date()): { from: string; to: string } {
  const day = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  const month = (n: number) => new Date(now.getFullYear(), now.getMonth() + n, 1);
  const bounds: Record<Period, [Date, Date]> = {
    today: [day(0), day(1)],
    yesterday: [day(-1), day(0)],
    last_7_days: [day(-6), day(1)],
    this_month: [month(0), month(1)],
    last_month: [month(-1), month(0)],
  };
  const [from, to] = bounds[period];
  return { from: from.toISOString(), to: to.toISOString() };
}

export const periodLabel = (p: string) => p.replaceAll("_", " ");
