// Stands in for the crawl itself (lib/internal-links/service), which a test finishes by hand, and for the
// Brain's record of it (lib/brain/activity).
import type { IlBuiltMap } from "../../../../../lib/internal-links/build";

export interface Crawl {
  property: string;
  progress(phase: string, done?: number, total?: number): void;
  finish(map: IlBuiltMap): void;
  fail(message: string): void;
}
export const crawls: Crawl[] = [];

export const analyzeInternalLinks = (property: string, _source: string, onProgress?: (p: { phase: string; done: number; total: number }) => void) =>
  new Promise<IlBuiltMap>((resolve, reject) => {
    crawls.push({
      property,
      progress: (phase, done = 0, total = 0) => onProgress?.({ phase, done, total }),
      finish: resolve,
      fail: (message) => reject(new Error(message)),
    });
  });

export const recorded: { property: string; runId?: string | null }[] = [];
export const ilinksFromMap = () => ({});
export const recordInternalLinks = (input: { property: string; runId?: string | null }) => void recorded.push({ property: input.property, runId: input.runId });
