"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, FileStack, FolderOpen, LoaderCircle, Plus, RefreshCw } from "lucide-react";
import { Switch } from "@/components/audit/Switch";
import { Blank, DetailHead, DetailRows, DetailSection, shortDate } from "@/components/carousels/parts";
import { fixFor, refusalText, type Refusal } from "@/components/carousels/refusal";
import { Site } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/hooks/useReports";
import { SOURCE_NAME, buildFile, download, FILE_NAME, outlineOf, type Outline } from "./outline";
import type { LlmsResult } from "./types";

/**
 * The saved files, one for each domain, and the sections inside each one. They're also what makes the
 * daily refresh and the downloads possible.
 */

export interface LlmsSavedSummary {
  id: string;
  domain: string;
  savedAt: string;
  pages: number;
  totalUrls: number;
  source: string;
  aiEnhanced: boolean;
  siteName: string;
  schedule: { daily: boolean; lastRunAt: string };
  runs: number;
}

export interface LlmsFiles {
  files: LlmsSavedSummary[];
  loading: boolean;
  /** What's running: "<id>:txt", "<id>:full" or "<id>:sync". One thing at a time. */
  busy: string | null;
  /** Each file's first lines and sections, once read. null means it couldn't be read. */
  outlines: Record<string, Outline | null>;
  /** Why the last Sync didn't work. */
  trouble: { text: string; fix: "sites" | "keys" | null } | null;
  dismiss: () => void;
  save: (file: LlmsSavedSummary, full: boolean) => Promise<void>;
  sync: (file: LlmsSavedSummary) => Promise<void>;
  setDaily: (file: LlmsSavedSummary, daily: boolean) => Promise<void>;
}

export function useLlmsFiles(): LlmsFiles {
  const [files, setFiles] = useState<LlmsSavedSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [outlines, setOutlines] = useState<Record<string, Outline | null>>({});
  const [trouble, setTrouble] = useState<LlmsFiles["trouble"]>(null);

  const load = useCallback(async () => {
    try {
      const res: { files?: LlmsSavedSummary[] } = await fetch("/api/llms/saved", {
        cache: "no-store",
      }).then((r) => r.json());
      setFiles(res.files ?? []);
    } catch {
      setFiles([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Fetch the full doc — the card list deliberately doesn't carry `pages`. */
  const fetchDoc = useCallback(async (id: string): Promise<LlmsResult | null> => {
    try {
      const res: { found?: boolean; doc?: LlmsResult } = await fetch(
        `/api/llms/saved?id=${encodeURIComponent(id)}`,
        { cache: "no-store" },
      ).then((r) => r.json());
      return res.found && res.doc ? res.doc : null;
    } catch {
      return null;
    }
  }, []);

  // A file can be megabytes, so they're read one after another, and only the outline of each is kept.
  const next = files.find((f) => outlines[f.id] === undefined)?.id;
  useEffect(() => {
    if (!next) return;
    let live = true;
    void fetchDoc(next).then((doc) => {
      if (live) setOutlines((all) => ({ ...all, [next]: doc && outlineOf(doc) }));
    });
    return () => {
      live = false;
    };
  }, [next, fetchDoc]);

  const save = async (file: LlmsSavedSummary, full: boolean) => {
    setBusy(file.id + (full ? ":full" : ":txt"));
    const doc = await fetchDoc(file.id);
    if (doc) {
      const kind = full ? "full" : "txt";
      download(buildFile(doc, kind), FILE_NAME[kind]);
    }
    setBusy(null);
  };

  const sync = async (file: LlmsSavedSummary) => {
    setBusy(file.id + ":sync");
    setTrouble(null);
    try {
      const answer = (await fetch("/api/llms/saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: file.id, action: "sync" }),
      }).then((r) => r.json())) as Refusal | null;
      // The card stays as it was, so say why nothing changed.
      if (answer?.error) {
        setTrouble({ text: `Couldn't sync ${file.domain}. ${refusalText(answer) ?? `(${String(answer.error)})`}`, fix: fixFor(answer.error) });
      }
      await load();
    } catch {
      setTrouble({ text: `Couldn't sync ${file.domain}. Try again.`, fix: null });
    } finally {
      setBusy(null);
    }
  };

  const setDaily = async (file: LlmsSavedSummary, daily: boolean) => {
    // Optimistic — the toggle should feel instant.
    setFiles((prev) =>
      prev.map((f) => (f.domain === file.domain ? { ...f, schedule: { ...f.schedule, daily } } : f)),
    );
    try {
      await fetch("/api/llms/saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: file.domain, daily }),
      });
    } catch {
      void load();
    }
  };

  return { files, loading, busy, outlines, trouble, dismiss: () => setTrouble(null), save, sync, setDaily };
}

const SyncIcon = ({ on }: { on: boolean }) => <RefreshCw aria-hidden className={on ? "animate-spin motion-reduce:animate-none" : ""} />;

const dailyNote = (file: LlmsSavedSummary) =>
  file.aiEnhanced
    ? "Regenerates once a day while RanknestAI is open — without AI summaries, so nothing is spent while you're away. Press Sync to rebuild with AI."
    : "Regenerates once a day while RanknestAI is open";

export function LlmsSavedCards({ files: { files, loading, busy, outlines, save, sync, setDaily } }: { files: LlmsFiles }) {
  if (loading) {
    return (
      <Blank icon={LoaderCircle} role="status">
        <p>Loading saved files…</p>
      </Blank>
    );
  }

  if (!files.length) {
    return (
      <Blank icon={FolderOpen} title="No saved files yet">
        <p>Generate one and it is kept here — ready to view, download or refresh.</p>
        <Link href="/ai/llms-txt/new" className="rn-btn rn-btn-pri">
          <Plus aria-hidden /> New llms.txt
        </Link>
      </Blank>
    );
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <h2 className="font-semibold text-ink">Your llms.txt files</h2>
        <span className="rn-tag tabular-nums">{files.length}</span>
      </div>

      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(310px,100%),1fr))] items-start gap-3">
        {files.map((file) => {
          const syncing = busy === `${file.id}:sync`;
          return (
            <li key={file.id} className="min-w-0 rounded-lg border border-line bg-panel">
              <div className="flex flex-col gap-2.5 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="truncate text-[13px] leading-5 font-semibold text-ink" title={file.siteName}>
                      {file.siteName}
                    </h3>
                    <Site site={file.domain} className="text-ink2" />
                  </div>
                  {file.aiEnhanced && (
                    <span title="Summary written by AI" className="rn-tag shrink-0">
                      AI
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5 tabular-nums">
                  <span className="rn-tag">{file.pages} pages</span>
                  <span className="rn-tag">{SOURCE_NAME[file.source] ?? file.source}</span>
                  {file.runs > 1 && <span className="rn-tag">{file.runs} runs</span>}
                </div>

                <p className="text-[11px] leading-4 text-ink2 tabular-nums">
                  Updated {timeAgo(file.savedAt)} · {new Date(file.savedAt).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
                </p>

                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => void save(file, false)} disabled={!!busy} aria-label={`Download llms.txt for ${file.domain}`} className="rn-btn rn-btn-sm">
                    {busy === `${file.id}:txt` ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />} llms.txt
                  </button>
                  <button
                    type="button"
                    onClick={() => void save(file, true)}
                    disabled={!!busy}
                    title="The long form, with each page's excerpt"
                    aria-label={`Download llms-full.txt for ${file.domain}`}
                    className="rn-btn rn-btn-sm"
                  >
                    {busy === `${file.id}:full` ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <FileStack aria-hidden />} full
                  </button>
                  <Link href={`/ai/llms-txt/${file.id}`} aria-label={`Open the file for ${file.domain}`} className="rn-btn rn-btn-sm">
                    Open
                  </Link>
                  <button
                    type="button"
                    onClick={() => void sync(file)}
                    disabled={!!busy}
                    title="Re-crawl and rebuild with the same settings"
                    aria-label={syncing ? `Syncing ${file.domain}` : `Sync ${file.domain}`}
                    className="rn-btn rn-btn-sm"
                  >
                    <SyncIcon on={syncing} />
                    {syncing ? "Syncing…" : "Sync"}
                  </button>
                </div>

                <div className="flex items-center gap-2 text-ink" title={dailyNote(file)}>
                  <Switch checked={file.schedule.daily} onChange={(daily) => void setDaily(file, daily)} label={`Daily refresh for ${file.domain}`} />
                  <span aria-hidden>Refresh daily</span>
                </div>
              </div>
              <Start outline={outlines[file.id]} />
            </li>
          );
        })}
      </ul>

      <p className="max-w-[110ch] text-[11px] leading-4 text-ink2">
        {
          "Daily refresh runs while RanknestAI is open — it catches up on launch if a refresh came due while the app was closed. It can't run in the background. It never uses your AI model: the daily rebuild writes summaries from the pages' own titles and descriptions, so nothing is spent while you're away. Press Sync to rebuild with AI."
        }
      </p>
    </>
  );
}

/** How the file starts, and its sections. */
function Start({ outline }: { outline: Outline | null | undefined }) {
  return (
    <div className="flex min-h-28 flex-col gap-1 rounded-b-[7px] border-t border-line bg-sunk px-4 pt-3 pb-3.5 font-mono text-[11px] leading-4 text-ink">
      {outline ? (
        <>
          <span className="truncate"># {outline.siteName}</span>
          {outline.summary && (
            <span title={outline.summary} className="truncate text-ink2">
              &gt; {outline.summary}
            </span>
          )}
          {outline.sections.slice(0, 8).map((s) => (
            <span key={`${s.name} ${s.optional}`} className="flex justify-between gap-3">
              <span className="truncate">## {s.name}</span>
              <span className="text-ink3 tabular-nums">{s.count}</span>
            </span>
          ))}
          {outline.sections.length > 8 && <span className="text-ink3">{`and ${outline.sections.length - 8} more sections`}</span>}
        </>
      ) : (
        <span className="font-sans text-ink2">{outline === null ? "This file couldn't be read." : "Reading the file…"}</span>
      )}
    </div>
  );
}

/** How many pages each section has. Every bar is a share of its own file. */
export function LlmsSections({ files: { files, outlines }, sel, onPick }: { files: LlmsFiles; sel: string | undefined; onPick: (id: string) => void }) {
  return (
    <section aria-labelledby="llms-sections" className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h2 id="llms-sections" className="font-semibold text-ink">
          Sections in each file
        </h2>
        <span className="flex flex-wrap gap-3.5 text-[11px] text-ink2">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-[9px] rounded-sm bg-s1" /> Read first
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-[9px] rounded-sm bg-(--ref)" /> Optional
          </span>
        </span>
      </div>
      <ul>
        {files.map((f) => {
          const outline = outlines[f.id];
          const total = outline?.sections.reduce((n, s) => n + s.count, 0) ?? 0;
          return (
            <li key={f.id} className="border-t border-line first:border-t-0">
              <button
                type="button"
                aria-pressed={f.id === sel}
                aria-label={`${f.domain}, ${f.pages} pages: ${outline?.sections.map((s) => `${s.name} ${s.count}`).join(", ") ?? "not read yet"}`}
                onClick={() => onPick(f.id)}
                className={`flex w-full cursor-pointer flex-col gap-2 px-4 py-3.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${f.id === sel ? "bg-tint" : "hover:bg-raise"}`}
              >
                <span className="flex items-center justify-between gap-3">
                  <Site site={f.domain} className="font-medium text-ink" />
                  <span className="shrink-0 text-ink2 tabular-nums">{f.pages} pages</span>
                </span>
                {outline ? (
                  outline.sections.map((s) => (
                    <span
                      key={`${s.name} ${s.optional}`}
                      title={`${s.name}: ${s.count} of ${total} pages (${Math.round((s.count / total) * 100)}%)`}
                      className="grid grid-cols-[120px_minmax(0,1fr)_40px] items-center gap-3"
                    >
                      <span className="truncate text-ink">{s.name}</span>
                      <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-line">
                        <span className={`block h-full min-w-[3px] rounded-r-full ${s.optional ? "bg-(--ref)" : "bg-s1"}`} style={{ width: `${(s.count / total) * 100}%` }} />
                      </span>
                      <span className="text-right text-ink2 tabular-nums">{s.count}</span>
                    </span>
                  ))
                ) : (
                  <span className="text-ink2">{outline === null ? "This file couldn't be read." : "Reading the file…"}</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function FileDetails({ file, files: { busy, sync }, onClose }: { file: LlmsSavedSummary; files: LlmsFiles; onClose?: () => void }) {
  const syncing = busy === `${file.id}:sync`;
  return (
    <>
      <DetailHead kind={file.siteName} name={<Site site={file.domain} wrap />} onClose={onClose} />
      <DetailSection title="Details">
        <DetailRows
          rows={[
            ["Pages", file.pages],
            ["Source", SOURCE_NAME[file.source] ?? file.source],
            ["Runs", file.runs],
            ["Summary", file.aiEnhanced ? "Written by AI" : "From the site's own text"],
            ["Updated", shortDate(file.savedAt)],
          ]}
        />
      </DetailSection>
      <DetailSection title="Actions">
        <Link href={`/ai/llms-txt/${file.id}`} className="rn-btn rn-btn-pri w-full">
          Open
        </Link>
        <button type="button" onClick={() => void sync(file)} disabled={!!busy} title="Re-crawl and rebuild with the same settings" className="rn-btn w-full">
          <SyncIcon on={syncing} />
          {syncing ? "Syncing…" : "Sync"}
        </button>
      </DetailSection>
    </>
  );
}
