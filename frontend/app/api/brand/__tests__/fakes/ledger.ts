// What the fake stores have touched, and the only site they may touch. Anything else throws, so a
// route that picks another site fails its test even if its answer looks right.
interface Ledger {
  allowed: string | null;
  touched: string[];
}
const holder = globalThis as typeof globalThis & { __brandLedger?: Ledger };
export const ledger: Ledger = (holder.__brandLedger ??= { allowed: null, touched: [] });

export function touch(what: string, property: string): void {
  ledger.touched.push(`${what} ${property}`);
  if (property !== ledger.allowed) throw new Error(`${what} touched ${property}, but only ${ledger.allowed ?? "nothing"} was allowed`);
}
