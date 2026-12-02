import { useEffect, useState } from "react";

export async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${url}`, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => {
    throw new Error("The server is not responding.");
  });
  if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
  return data as T;
}

/** Loads a URL and reloads it whenever `version` changes, keeping the old data on screen meanwhile. */
export function useData<T>(url: string, version: number): { data?: T; error?: string } {
  const [state, setState] = useState<{ url: string; data?: T; error?: string }>({ url });
  useEffect(() => {
    let current = true;
    api<T>(url).then(
      (data) => current && setState({ url, data }),
      (e: Error) => current && setState({ url, error: e.message }),
    );
    return () => {
      current = false;
    };
  }, [url, version]);
  return state.url === url ? state : {};
}

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 });
export const inr = (paise: number) => money.format(paise / 100);
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const words = (s: string) => s.replaceAll("_", " ");
export const sentence = (s: string) => {
  const w = words(s);
  return w.charAt(0).toUpperCase() + w.slice(1);
};

const compact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 2 });
/** Shortens only from one lakh up, so smaller amounts stay exact. */
export const inrCompact = (paise: number) => (paise >= 1_00_000_00 ? compact.format(paise / 100) : inr(paise));
