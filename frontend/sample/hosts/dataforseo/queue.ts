/**
 * DataForSEO's queue: post tasks, see which are ready, then collect each result. Tasks are kept in the sample
 * data folder, so they survive a restart. Real tasks take up to 45 minutes; these take a few seconds.
 */
import fs from "node:fs";
import path from "node:path";
import { seeded } from "../../world";
import { ago } from "./drift";
import { taskId, type Payload } from "./envelope";

/** `ago` is the day it was posted for (../../asof.ts), so its result is for that day whenever it's collected. */
interface Queued { id: string; base: string; data: Payload; at: number; ready: number; collected: boolean; ago?: number }

const file = (): string | null => (process.env.SEOFY_DATA_DIR ? path.join(process.env.SEOFY_DATA_DIR, "sample-dataforseo-tasks.json") : null);
const KEEP = 5000;

function queue(): Map<string, Queued> {
  const g = globalThis as { __rnSampleTasks?: Map<string, Queued> };
  if (!g.__rnSampleTasks) {
    g.__rnSampleTasks = new Map();
    const f = file();
    if (f) try { for (const t of JSON.parse(fs.readFileSync(f, "utf8")) as Queued[]) g.__rnSampleTasks.set(t.id, t); } catch { /* no tasks yet */ }
  }
  return g.__rnSampleTasks;
}

function save(): void {
  const all = queue(), f = file();
  while (all.size > KEEP) all.delete(all.keys().next().value as string);
  if (!f) return;
  try { const temp = `${f}.tmp`; fs.writeFileSync(temp, JSON.stringify([...all.values()])); fs.renameSync(temp, f); } catch { /* they're still in memory */ }
}

let counter = 0;

/** Adds tasks for one endpoint and returns their ids, in order. */
export function post(base: string, list: Payload[]): string[] {
  const now = Date.now(), ids = list.map((data) => {
    const id = taskId(`${base}|${JSON.stringify(data)}|${now}|${(counter += 1)}`);
    const wait = data.priority === 2 ? 1500 + seeded(id) * 2500 : 3000 + seeded(id) * 6000;
    queue().set(id, { id, base, data, at: now, ready: now + wait, collected: false, ...(ago() ? { ago: ago() } : {}) });
    return id;
  });
  save();
  return ids;
}

/** Finished tasks that nobody has collected yet, up to 1,000. */
export const ready = (base: string): Queued[] => [...queue().values()].filter((t) => t.base === base && !t.collected && t.ready <= Date.now()).slice(0, 1000);

/** One task: its request when it's done, "waiting" when it isn't, or null when there's no such task. */
export function collect(base: string, id: string): Queued | "waiting" | null {
  const t = queue().get(id);
  if (!t || t.base !== base) return null;
  if (t.ready > Date.now()) return "waiting";
  if (!t.collected) { t.collected = true; save(); }
  return t;
}
