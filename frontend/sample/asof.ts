/**
 * Lets the script that fills the demo ask for the results a tool would have given on an earlier day, so a history shows real
 * changes. A request with the header `x-sample-days-ago: 14` gets the made-up services' answers from
 * 14 days ago, and so does any work it starts. Every other request, at the same moment, still gets today's.
 *
 * It only changes what the made-up services say. The app's own clock is left alone, and nothing saved is
 * changed (backdate.ts dates the item afterwards). Another website can't send this header: a browser asks
 * first, and the app never agrees.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import http from "node:http";
import { markResponse } from "./page";

export const DAYS_AGO_HEADER = "x-sample-days-ago";
/** The same as LONGEST_DAYS in backdate.ts. If this were shorter, a result from further back would quietly be today's. */
export const MOST_DAYS_AGO = 183;

const g = globalThis as { __rnSampleDaysAgo?: () => number; __rnSampleDaysAgoStore?: AsyncLocalStorage<number> };
const store = () => (g.__rnSampleDaysAgoStore ??= new AsyncLocalStorage<number>());

/** How many days ago the current request asked about. 0 is today. world.ts reads this too. */
export const daysAgo = (): number => store().getStore() ?? 0;

/** The header as a whole number of days, or 0 when it's missing or not a number from 1 to 183. */
export function readDaysAgo(value: unknown): number {
  const n = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : 0;
  return n <= MOST_DAYS_AGO ? n : 0;
}

export const atDaysAgo = <T>(days: number, run: () => T): T => store().run(days, run);

/** Every request a server in this process receives is handled with its own "days ago", and its answer is marked as the demo's (page.ts). */
export function startRequests() {
  if (g.__rnSampleDaysAgo) return;
  g.__rnSampleDaysAgo = daysAgo;
  const emit = http.Server.prototype.emit as (this: http.Server, event: string | symbol, ...args: unknown[]) => boolean;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    if (event !== "request") return emit.call(this, event, ...args);
    markResponse(args[1] as http.ServerResponse);
    const days = readDaysAgo((args[0] as http.IncomingMessage).headers[DAYS_AGO_HEADER]);
    return atDaysAgo(days, () => emit.call(this, event, ...args));
  } as typeof http.Server.prototype.emit;
}
