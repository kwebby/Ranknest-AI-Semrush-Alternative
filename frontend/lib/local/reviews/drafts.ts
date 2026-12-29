/**
 * Reply drafts, kept in one small JSON file in the data folder: <data>/local-review-drafts.json, by business id and
 * then by `${cid}|${reviewId}`. Never in public/ or the app folder. Server-only.
 *
 * Writes go one at a time (a promise chain) and replace the file in one step (a temp file renamed over it), so a
 * stop mid-write leaves the old file whole. A file that can't be read is treated as empty, and the next save replaces
 * it. The data are the user's own words and an AI's draft: shown as plain text only.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ReplyDraft } from "./types";

type Store = Record<string, Record<string, ReplyDraft>>;

/** Same folder as the database (lib/db/pg.ts). */
export const draftsFile = (): string => path.join(process.env.SEOFY_DATA_DIR || path.join(os.homedir(), ".ranknestai-dev"), "local-review-drafts.json");

const MAX_TEXT = 4000;
const KEY = /^[^|\s]{1,40}\|[^\s]{1,200}$/;

const clean = (raw: unknown): ReplyDraft | null => {
  const d = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!d || typeof d.text !== "string") return null;
  return {
    text: d.text.slice(0, MAX_TEXT),
    model: typeof d.model === "string" ? d.model.slice(0, 120) : "",
    at: typeof d.at === "string" ? d.at : new Date(0).toISOString(),
    edited: d.edited === true,
    repliedAt: typeof d.repliedAt === "string" ? d.repliedAt : null,
  };
};

async function readAll(): Promise<Store> {
  try {
    const json = JSON.parse(await fs.readFile(draftsFile(), "utf8")) as unknown;
    if (!json || typeof json !== "object" || Array.isArray(json)) return {};
    const out: Store = {};
    for (const [business, drafts] of Object.entries(json as Record<string, unknown>)) {
      if (!drafts || typeof drafts !== "object") continue;
      const kept: Record<string, ReplyDraft> = {};
      for (const [key, draft] of Object.entries(drafts as Record<string, unknown>)) {
        const d = KEY.test(key) ? clean(draft) : null;
        if (d) kept[key] = d;
      }
      out[business] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

type G = typeof globalThis & { __rnReviewDraftsChain?: Promise<unknown> };
const g = globalThis as G;

/** Runs one change at a time, in order, each reading the file the one before it wrote. */
function change<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const run = (g.__rnReviewDraftsChain ?? Promise.resolve()).then(async () => {
    const store = await readAll();
    const out = await fn(store);
    const file = draftsFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(store), { mode: 0o600 });
    await fs.rename(temp, file);
    return out;
  });
  g.__rnReviewDraftsChain = run.catch(() => undefined);
  return run;
}

/** A business's drafts. */
export async function draftsOf(businessId: string): Promise<Record<string, ReplyDraft>> {
  await (g.__rnReviewDraftsChain ?? Promise.resolve());
  return (await readAll())[businessId] ?? {};
}

/** Saves a draft's text (and who wrote it). `edited` marks the user's own changes. */
export function saveDraft(businessId: string, key: string, draft: { text: string; model?: string; edited?: boolean }): Promise<ReplyDraft | null> {
  if (!KEY.test(key)) return Promise.resolve(null);
  return change((store) => {
    const was = store[businessId]?.[key];
    const next: ReplyDraft = {
      text: draft.text.slice(0, MAX_TEXT),
      model: draft.model ?? was?.model ?? "",
      at: new Date().toISOString(),
      edited: draft.edited ?? false,
      repliedAt: was?.repliedAt ?? null,
    };
    (store[businessId] ??= {})[key] = next;
    return next;
  });
}

/** Marks a review as replied on Google (or not). A review with no draft gets an empty one to hold the mark. */
export function markReplied(businessId: string, key: string, replied: boolean): Promise<ReplyDraft | null> {
  if (!KEY.test(key)) return Promise.resolve(null);
  return change((store) => {
    const was = store[businessId]?.[key] ?? { text: "", model: "", at: new Date().toISOString(), edited: false, repliedAt: null };
    const next: ReplyDraft = { ...was, repliedAt: replied ? new Date().toISOString() : null };
    (store[businessId] ??= {})[key] = next;
    return next;
  });
}

/** Removes one draft. */
export function deleteDraft(businessId: string, key: string): Promise<boolean> {
  return change((store) => {
    const had = !!store[businessId]?.[key];
    if (had) delete store[businessId][key];
    return had;
  });
}

/** Removes a business's drafts (when it's deleted, or to tidy up). */
export function deleteDraftsOf(businessId: string): Promise<number> {
  return change((store) => {
    const n = Object.keys(store[businessId] ?? {}).length;
    delete store[businessId];
    return n;
  });
}
