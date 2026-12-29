// lib/geo/brandperf.ts's analysis, for Brand Performance's tests: the part that costs money. Every call
// is one paid start, and it goes on until the test ends it. Its state is shared (see property.ts).
import { ambientSignal } from "@/lib/ai/agent/signal";
import { brandFromDomain, normalizeDomain } from "@/lib/geo/aivis-demo";
import { demoBrandPerfReport } from "@/lib/geo/brandperf-demo";
import type { BrandPerfReport } from "@/lib/geo/types";

interface Opts {
  domain: string;
  brand?: string;
  competitors?: string[];
  locationName?: string;
  languageCode?: string;
}
export interface PaidStart {
  opts: Opts;
  /** AI chat's Stop signal, if it was started with one: it would then end with the chat. */
  stop: AbortSignal | undefined;
  progress: (phase: string, done: number) => void;
  finish: (over?: Partial<BrandPerfReport>) => void;
  fail: (message: string) => void;
}
const shared = globalThis as unknown as { __paidStarts?: PaidStart[] };
export const paidStarts: PaidStart[] = (shared.__paidStarts ??= []);

export const brandPerformance = (opts: Opts, onProgress?: (p: { phase: string; done: number; total: number }) => void): Promise<BrandPerfReport> =>
  new Promise((resolve, reject) => {
    const domain = normalizeDomain(opts.domain);
    paidStarts.push({
      opts,
      stop: ambientSignal(),
      progress: (phase, done) => onProgress?.({ phase, done, total: 5 }),
      finish: (over) => {
        const report = demoBrandPerfReport(domain, opts.brand?.trim() || brandFromDomain(domain), opts.locationName || "United States", opts.languageCode || "en", new Date().toISOString());
        // Which start it's from, so a test can tell reports apart.
        resolve({ ...report, demo: false, tier: "full", note: undefined, insight: `Report ${paidStarts.length}`, ...over });
      },
      fail: (message) => reject(new Error(message)),
    });
  });
