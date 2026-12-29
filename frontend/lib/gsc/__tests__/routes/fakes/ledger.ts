// What the fake services were asked to do, and the only site they may do it for. Any other site
// throws, so a route that picks another one fails its test even if its answer looks right.
interface Ledger {
  allowed: string | null;
  touched: string[];
  /** What was sent to an AI. */
  prompts: string[];
}
const holder = globalThis as typeof globalThis & { __siteLedger?: Ledger };
export const ledger: Ledger = (holder.__siteLedger ??= { allowed: null, touched: [], prompts: [] });

/** `site`: the one used, null for none, or "every site". */
export function touch(what: string, site: string | null | undefined): void {
  ledger.touched.push(`${what}: ${site ?? "none"}`);
  if (site && site !== ledger.allowed) throw new Error(`${what} used ${site}, but only ${ledger.allowed ?? "no site"} was allowed`);
}
/** Something with no site of its own that spends. */
export const spend = (what: string): void => void ledger.touched.push(what);
