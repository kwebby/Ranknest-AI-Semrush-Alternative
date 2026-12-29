"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, FileStack, FileText } from "lucide-react";
import { FOCUS } from "@/components/carousels/parts";
import { Segmented } from "@/components/v2/Segmented";
import { Site } from "@/components/v2/SiteIcon";
import { FILE_NAME, buildFile, download, headingLine, linesOf, shelves, type FileKind } from "./outline";
import type { LlmsResult } from "./types";

/**
 * The file itself: llms.txt (the links) or llms-full.txt (each page's text), as numbered lines or as a
 * page that's easier to read. Copy and Download always give the file's exact text.
 *
 * The token figure is a rough guide, the text's length divided by 4, to show whether the file fits in a
 * model's context window.
 */

/** Lines drawn together. Typing in the editor redraws only the parts that changed, even in a very long file. */
const PART = 100;

export function LlmsPreview({
  result,
  kind,
  onKind,
  read,
  sel,
  onPick,
  jump,
}: {
  result: LlmsResult;
  kind: FileKind;
  onKind: (kind: FileKind) => void;
  /** Show the readable page instead of the lines. */
  read: boolean;
  /** The page marked in the file. */
  sel: string | null;
  onPick: (url: string) => void;
  /** Offer a list of sections, for the views without the editor. */
  jump: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [section, setSection] = useState("");
  const box = useRef<HTMLDivElement>(null);

  const text = useMemo(() => buildFile(result, kind), [result, kind]);
  const lines = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]);
  const groups = useMemo(() => shelves(result), [result]);
  const included = useMemo(() => result.pages.filter((p) => p.include), [result]);
  const page = sel ? result.pages.find((p) => p.url === sel) : undefined;
  const at = useMemo(() => (sel ? linesOf(lines, kind, sel) : null), [lines, kind, sel]);

  /** Scrolls only this box. scrollIntoView would move the whole page too. */
  const show = (target: string) => {
    const el = box.current?.querySelector<HTMLElement>(target);
    if (!box.current || !el) return;
    box.current.scrollTop += el.getBoundingClientRect().top - box.current.getBoundingClientRect().top - 60;
  };
  // Bring a newly picked page into view. Not while its text is edited, or the box would jump around.
  useEffect(() => {
    if (sel) show('[data-mark="first"]');
  }, [sel, kind, read]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard denied — the Download button still works */
    }
  };

  const name = FILE_NAME[kind];
  return (
    <section aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2">
        <Segmented
          label="File"
          size="sm"
          options={[
            { value: "txt", label: FILE_NAME.txt, icon: FileText },
            { value: "full", label: FILE_NAME.full, icon: FileStack },
          ]}
          value={kind}
          onChange={onKind}
        />
        <span className="text-[11px] text-ink2 tabular-nums">
          {kind === "txt" ? `${included.length} links` : `${included.length} pages`} · ~{Math.round(text.length / 4).toLocaleString("en-US")} tokens
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {jump && kind === "txt" && groups.length > 1 && (
            <select
              aria-label="Go to a section"
              value={section}
              onChange={(e) => {
                setSection("");
                const line = headingLine(lines, e.target.value);
                show(read ? `[data-section="${groups.findIndex((g) => g.name === e.target.value)}"]` : `[data-line="${line}"]`);
              }}
              className="rn-in w-40"
            >
              <option value="">Go to a section</option>
              {groups.map((g) => (
                <option key={`${g.name} ${g.optional}`} value={g.name}>
                  {`${g.name} (${g.pages.length})`}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={() => void copy()} className="rn-btn rn-btn-sm">
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
          </button>
          <button type="button" onClick={() => download(text, name)} aria-label={`Download ${name}`} className="rn-btn rn-btn-pri rn-btn-sm">
            <Download aria-hidden /> Download
          </button>
        </div>
      </div>

      <div
        ref={box}
        tabIndex={0}
        role="region"
        aria-label={read ? "Readable preview" : `Text of ${name}`}
        className={`min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${read ? "" : "bg-sunk py-3 font-mono text-xs leading-5"}`}
      >
        {read ? (
          <Readable result={result} kind={kind} sel={sel} onPick={onPick} />
        ) : (
          Array.from({ length: Math.ceil(lines.length / PART) }, (_, i) => {
            const start = i * PART;
            const end = Math.min(lines.length, start + PART) - 1;
            const touches = at && at[0] <= end && at[1] >= start;
            return <Part key={i} start={start} text={lines.slice(start, start + PART).join("\n")} from={touches ? at[0] : -1} to={touches ? at[1] : -1} />;
          })
        )}
      </div>

      <div role="status" className="flex min-h-[34px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line px-4 py-1.5 text-[11px] text-ink2 tabular-nums">
        {page ? (
          <>
            <Site site={page.url} size={14} />
            <span>
              {!at ? "Left out" : at[0] === at[1] ? `Line ${at[0] + 1}` : `Lines ${at[0] + 1} to ${at[1] + 1}`} · {page.wordCount.toLocaleString("en-US")} words
            </span>
          </>
        ) : (
          <>
            <span>Choose a page to find its line in the file.</span>
            <span>{lines.length.toLocaleString("en-US")} lines</span>
          </>
        )}
      </div>
    </section>
  );
}

const Part = memo(function Part({ start, text, from, to }: { start: number; text: string; /** The marked lines, or -1. */ from: number; to: number }) {
  return (
    // The browser skips the parts that are out of sight.
    <div className="[contain-intrinsic-size:auto_2000px] [content-visibility:auto]">
      {text.split("\n").map((line, i) => {
        const n = start + i;
        const on = n >= from && n <= to;
        return (
          <div key={n} data-line={n} data-mark={n === from ? "first" : undefined} className={`grid grid-cols-[44px_minmax(0,1fr)] gap-3 pr-4 ${on ? "bg-tint" : ""}`}>
            <span aria-hidden className="text-right text-ink3 select-none">
              {n + 1}
            </span>
            <span className="min-h-5 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
              <Line text={line} />
            </span>
          </div>
        );
      })}
    </div>
  );
});

/** One line, with headings, the summary, addresses and descriptions told apart. Its text stays exactly the same. */
function Line({ text }: { text: string }) {
  if (/^#{1,2} /.test(text)) return <span className="font-semibold">{text}</span>;
  if (text.startsWith("> ")) return <span className="text-ink2">{text}</span>;
  if (text === "---") return <span className="text-ink3">{text}</span>;
  const source = /^(Source: )(https?:\/\/\S+)$/.exec(text);
  if (source) {
    return (
      <>
        <span className="text-ink3">{source[1]}</span>
        <span className="text-acc-ink">{source[2]}</span>
      </>
    );
  }
  const link = /^(- \[.*?\])(\(https?:\/\/[^\s)]*\))(.*)$/.exec(text);
  if (!link) return <>{text}</>;
  return (
    <>
      {link[1]}
      <span className="text-acc-ink">{link[2]}</span>
      <span className="text-ink2">{link[3]}</span>
    </>
  );
}

/** The same file, laid out to read. */
function Readable({ result, kind, sel, onPick }: { result: LlmsResult; kind: FileKind; sel: string | null; onPick: (url: string) => void }) {
  return (
    <article className="mx-auto flex max-w-[680px] flex-col gap-6 px-5 pt-7 pb-10">
      <header className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold text-ink [overflow-wrap:anywhere]">{result.siteName.trim() || result.domain}</h2>
        {result.summary.trim() && <p className="rounded-md bg-raise px-3 py-2 text-[13px] leading-5 text-ink">{result.summary.trim()}</p>}
        {kind === "txt" && result.intro.trim() && <p className="max-w-[68ch] text-[13px] leading-[21px] whitespace-pre-wrap text-ink">{result.intro.trim()}</p>}
      </header>
      {kind === "txt"
        ? shelves(result).map((group, i) => (
            <section key={`${group.name} ${group.optional}`} data-section={i} aria-label={group.name} className="flex flex-col gap-2">
              <h3 className="text-[13px] font-semibold text-ink">{group.name}</h3>
              <ul className="-mx-2 flex flex-col gap-0.5">
                {group.pages.map((p) => (
                  <li key={p.url}>
                    <button
                      type="button"
                      aria-pressed={p.url === sel}
                      data-mark={p.url === sel ? "first" : undefined}
                      onClick={() => onPick(p.url)}
                      className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left ${FOCUS} ${p.url === sel ? "bg-tint" : "hover:bg-raise"}`}
                    >
                      <span className="font-medium text-acc-ink [overflow-wrap:anywhere]">{p.title}</span>
                      <Site site={p.url} size={14} className="text-[11px] text-ink3" />
                      {p.description && <span className="text-ink2 [overflow-wrap:anywhere]">{p.description}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        : result.pages
            .filter((p) => p.include)
            .map((p) => (
              <section key={p.url} aria-label={p.title} data-mark={p.url === sel ? "first" : undefined} className="flex flex-col gap-2 border-t border-line pt-4">
                <button
                  type="button"
                  aria-pressed={p.url === sel}
                  onClick={() => onPick(p.url)}
                  className={`w-fit cursor-pointer rounded-sm text-left text-[13px] font-semibold [overflow-wrap:anywhere] hover:text-acc-ink ${FOCUS} ${p.url === sel ? "text-acc-ink" : "text-ink"}`}
                >
                  {p.title}
                </button>
                <Site site={p.url} size={14} className="text-[11px] text-ink3" />
                <p className="max-w-[68ch] text-[13px] leading-[21px] whitespace-pre-wrap text-ink2 [overflow-wrap:anywhere]">{(p.excerpt || p.description || "").trim()}</p>
              </section>
            ))}
    </article>
  );
}
