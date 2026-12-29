"use client";

import { useEffect, useMemo, useState } from "react";
import { FOCUS, Panel } from "@/components/carousels/parts";
import { Site } from "@/components/v2/SiteIcon";
import type { LlmsPage, LlmsResult } from "./types";

/**
 * The file's name and summary, and which pages go in it.
 *
 * You can rename a section in place. That renames it for every page in it and in `sectionOrder`, so it
 * keeps its place in the file. A name changes when you leave the box or press Enter, not as you type:
 * halfway through, it could match another section's name, which would merge the two for good.
 */

export function LlmsEditor({
  result,
  patch,
  sel,
  onPick,
}: {
  result: LlmsResult;
  patch: (fn: (prev: LlmsResult) => LlmsResult) => void;
  /** The address of the page marked in the file. */
  sel: string | null;
  onPick: (url: string) => void;
}) {
  const sections = useMemo(
    () =>
      [
        ...result.sectionOrder,
        ...[...new Set(result.pages.map((p) => p.section))].filter((s) => !result.sectionOrder.includes(s)),
      ]
        .map((name) => ({ name, pages: result.pages.filter((p) => p.section === name) }))
        .filter((s) => s.pages.length),
    [result],
  );

  const patchPage = (url: string, fn: (page: LlmsPage) => LlmsPage) =>
    patch((prev) => ({ ...prev, pages: prev.pages.map((p) => (p.url === url ? fn(p) : p)) }));

  const renameSection = (from: string, to: string) =>
    patch((prev) => ({
      ...prev,
      // Two sections given the same name become one, which is listed once.
      sectionOrder: [...new Set(prev.sectionOrder.map((s) => (s === from ? to : s)))],
      pages: prev.pages.map((p) => (p.section === from ? { ...p, section: to } : p)),
    }));

  return (
    <>
      <Panel title="File metadata" action={<Site site={result.domain} className="text-ink2" />} className="shrink-0">
        <label className="rn-label">
          Site name (H1)
          <input value={result.siteName} onChange={(e) => patch((prev) => ({ ...prev, siteName: e.target.value }))} className="rn-in" />
        </label>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3">
          <label className="rn-label">
            Summary (blockquote)
            <textarea value={result.summary} onChange={(e) => patch((prev) => ({ ...prev, summary: e.target.value }))} rows={2} className="rn-in resize-y" />
          </label>
          <label className="rn-label">
            Intro context (optional · no headings)
            <textarea
              value={result.intro}
              onChange={(e) => patch((prev) => ({ ...prev, intro: e.target.value }))}
              rows={2}
              placeholder="Optional extra context…"
              className="rn-in resize-y"
            />
          </label>
        </div>
      </Panel>

      <section aria-labelledby="llms-pages" className="flex min-h-72 flex-[1_0_288px] flex-col overflow-hidden rounded-lg border border-line bg-panel">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
          <h2 id="llms-pages" className="font-semibold text-ink">
            Pages
          </h2>
          <span className="text-[11px] text-ink2 tabular-nums">
            {result.pages.filter((p) => p.include).length} of {result.pages.length} included · tick <span className="font-medium text-ink">Opt</span> to move to ## Optional
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {sections.map((section, i) => (
            // By place, not by name: a renamed section is still the same one.
            <div key={i} className="border-b border-line last:border-b-0">
              <div className="sticky top-0 z-[1] flex items-center gap-2 bg-panel px-4 py-1">
                <span aria-hidden className="font-mono text-[11px] text-ink3">
                  ##
                </span>
                <SectionName name={section.name} onRename={(to) => renameSection(section.name, to)} />
                <span className="text-[11px] text-ink3 tabular-nums">
                  {section.pages.filter((p) => p.include).length}/{section.pages.length}
                </span>
              </div>

              <ul className="pb-1">
                {section.pages.map((page) => {
                  const on = page.url === sel;
                  return (
                    <li key={page.url} className={`flex items-center gap-2.5 px-4 ${on ? "bg-tint" : ""}`}>
                      <input
                        type="checkbox"
                        checked={page.include}
                        onChange={() => patchPage(page.url, (p) => ({ ...p, include: !p.include }))}
                        aria-label={`Include ${page.title}`}
                        className={`size-3.5 shrink-0 cursor-pointer accent-acc ${FOCUS}`}
                      />
                      <button
                        type="button"
                        aria-pressed={on}
                        title="Find it in the file"
                        onClick={() => onPick(page.url)}
                        className={`min-w-0 flex-1 cursor-pointer rounded-sm py-1 text-left ${FOCUS}`}
                      >
                        <span className={`block truncate ${page.include ? "text-ink" : "text-ink3 line-through"}`}>{page.title}</span>
                        <span className="block truncate text-[11px] leading-4 text-ink3">{page.url.replace(/^https?:\/\/[^/]+/, "") || "/"}</span>
                      </button>
                      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-ink2" title="Render under ## Optional">
                        <input
                          type="checkbox"
                          checked={page.optional}
                          onChange={() => patchPage(page.url, (p) => ({ ...p, optional: !p.optional }))}
                          aria-label={`List ${page.title} under Optional`}
                          className={`size-3.5 cursor-pointer accent-acc ${FOCUS}`}
                        />
                        Opt
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

function SectionName({ name, onRename }: { name: string; onRename: (to: string) => void }) {
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const save = () => {
    const to = draft.trim();
    if (to && to !== name) onRename(to);
    else setDraft(name);
  };
  return (
    <input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
        else if (e.key === "Escape") setDraft(name);
      }}
      aria-label={`Name of the ${name} section`}
      className="rn-in min-h-[26px] flex-1 bg-transparent px-1.5 py-1 font-semibold"
    />
  );
}
