import type { BacklinkOverview } from "@/lib/backlinks/types";

/** One month of a profile: what came and went, and where that left it. Null is a number the report doesn't have. */
export interface Month {
  /** "2026-11" */
  key: string;
  /** "Nov 2026" */
  label: string;
  /** "Nov" */
  short: string;
  newDomains: number | null;
  lostDomains: number | null;
  domains: number | null;
  newBacklinks: number | null;
  lostBacklinks: number | null;
  backlinks: number | null;
  /** 0 to 100, like every other authority on the page. The report keeps it as 0 to 1,000. */
  authority: number | null;
}

const NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The last 12 months in a report, oldest first. Its totals and its new and lost links come as two lists. */
export function monthsOf(overview: Pick<BacklinkOverview, "history" | "newLost">): Month[] {
  const months = new Map<string, Month>();
  const at = (date: string): Month | null => {
    const key = String(date ?? "").slice(0, 7);
    const name = NAMES[Number(key.slice(5)) - 1];
    if (!/^\d{4}-\d{2}$/.test(key) || !name) return null;
    let month = months.get(key);
    if (!month) {
      month = { key, label: `${name} ${key.slice(0, 4)}`, short: name, newDomains: null, lostDomains: null, domains: null, newBacklinks: null, lostBacklinks: null, backlinks: null, authority: null };
      months.set(key, month);
    }
    return month;
  };
  for (const p of overview.history) {
    const month = at(p.date);
    if (month) Object.assign(month, { domains: p.referringDomains, backlinks: p.backlinks, authority: Math.round(p.rank / 10) });
  }
  for (const p of overview.newLost) {
    const month = at(p.date);
    if (month) {
      Object.assign(month, {
        newDomains: p.newReferringDomains,
        lostDomains: p.lostReferringDomains,
        newBacklinks: p.newBacklinks,
        lostBacklinks: p.lostBacklinks,
      });
    }
  }
  return [...months.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).slice(-12);
}
