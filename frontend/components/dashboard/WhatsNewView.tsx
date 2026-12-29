"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BookOpen, ChevronLeft, ChevronRight, Columns3, ListTree, X } from "lucide-react";
import { RELEASES, type Change, type ChangeKind, type Release } from "@/lib/changelog";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteText } from "@/components/v2/SiteIcon";
import { KINDS, RELEASE_LAYOUTS, countOf, daysSince, gapLabel, plural, releaseDate, releasesWith, type KindFilter, type ReleaseLayout } from "./releases";
import { useNarrow } from "./useNarrow";
import { useViewParam } from "./useViewParam";

/**
 * /whats-new: the release notes, newest first.
 *
 *  - Timeline (the usual view): four releases to a page, so it stays a sensible length as the list
 *    grows. "Newer" goes towards page 1.
 *  - Reader: every release on the left, and the picked one on its own, grouped by kind.
 *  - By kind: the page's releases in 320 px columns of what's new, improved and fixed.
 *
 * Every note is shown exactly as it's written in lib/changelog.ts. The details panel shows the
 * picked release.
 */

const PER_PAGE = 4;

const VIEWS: PageView<ReleaseLayout>[] = [
  { value: "timeline", label: "Timeline", icon: ListTree },
  { value: "reader", label: "Reader", icon: BookOpen },
  { value: "kinds", label: "By kind", icon: Columns3 },
];

const LABEL = Object.fromEntries(KINDS.map((k) => [k.kind, k.label])) as Record<ChangeKind, string>;
const TONE: Record<ChangeKind, string> = { feature: "text-acc-ink", improvement: "text-ink", fix: "text-ink2" };
const FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc";

export function WhatsNewView() {
  const [layout, setLayout] = useViewParam(RELEASE_LAYOUTS, "timeline");
  const narrow = useNarrow();
  const [kind, setKind] = useState<KindFilter>("all");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<{ version: string; note: string | null } | null>(null);

  const listed = releasesWith(RELEASES, kind);
  const pages = Math.max(1, Math.ceil(listed.length / PER_PAGE));
  const at = Math.min(page, pages - 1);
  const visible = listed.slice(at * PER_PAGE, at * PER_PAGE + PER_PAGE);

  const version = picked?.version ?? RELEASES[0]?.version;
  const release = RELEASES.find((r) => r.version === version) ?? RELEASES[0];
  const reading = Math.max(0, listed.findIndex((r) => r.version === version));

  // Another page, or another release in the reader, starts at its top.
  const timeline = useRef<HTMLOListElement>(null);
  const article = useRef<HTMLElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else timeline.current?.closest("[data-frame-main]")?.scrollTo({ top: 0 });
  }, [at]);
  useEffect(() => {
    article.current?.scrollTo({ top: 0 });
  }, [version]);

  const total = (k: KindFilter) => RELEASES.reduce((sum, r) => sum + countOf(r, k), 0);
  const pick = (v: string, note: string | null = null) => setPicked({ version: v, note });
  const read = (i: number) => {
    const next = listed[Math.max(0, Math.min(listed.length - 1, i))];
    if (next) pick(next.version);
  };
  const showDetails = layout !== "reader" && !!release && (!narrow || !!picked);

  return (
    <>
      <PageTools views={VIEWS} view={layout} onView={setLayout} ask="What's new in RanknestAI, and which of it would help me most?" />
      <Frame
        title="What's New"
        subtitle="Everything we've shipped, newest first."
        flush={layout !== "timeline"}
        tabs={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented
              label="Show"
              size="sm"
              options={[{ value: "all" as KindFilter, label: `All ${total("all")}` }, ...KINDS.map((k) => ({ value: k.kind as KindFilter, label: `${k.label} ${total(k.kind)}` }))]}
              value={kind}
              onChange={(next) => {
                setKind(next);
                setPage(0);
              }}
            />
            {layout === "reader" ? (
              <Steps label={`${reading + 1} of ${listed.length}`} atStart={reading === 0} atEnd={reading >= listed.length - 1} onNewer={() => read(reading - 1)} onOlder={() => read(reading + 1)} />
            ) : (
              layout === "kinds" && pages > 1 && <PageSteps at={at} pages={pages} onPage={setPage} />
            )}
          </div>
        }
        inspector={
          showDetails && release ? (
            <ReleaseDetails
              release={release}
              note={picked?.version === release.version ? picked.note : null}
              onRead={() => {
                // The reader lists only what the filter shows.
                if (!listed.some((r) => r.version === release.version)) setKind("all");
                pick(release.version);
                setLayout("reader");
              }}
              onClose={narrow ? () => setPicked(null) : undefined}
            />
          ) : null
        }
        inspectorLabel="Release details"
      >
        {layout === "timeline" && (
          <>
            <ol ref={timeline} aria-label="Releases" className="relative flex flex-col">
              <li aria-hidden className="absolute top-5 bottom-5 left-[102px] w-0.5 bg-line2" />
              {visible.map((r) => (
                <TimelineRelease key={r.version} release={r} gap={gapLabel(RELEASES, r.version)} on={r.version === version && showDetails} onPick={() => pick(r.version)} />
              ))}
            </ol>
            {pages > 1 && (
              <div className="flex justify-center">
                <PageSteps at={at} pages={pages} onPage={setPage} />
              </div>
            )}
          </>
        )}

        {layout === "reader" && listed[reading] && (
          <div className="flex min-h-0 flex-1 px-4 pb-(--tools-room)">
            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-panel text-xs">
              <ul aria-label="Releases" className="w-[clamp(200px,32%,340px)] shrink-0 overflow-y-auto border-r border-line">
                {listed.map((r, i) => (
                  <li key={r.version} className="border-t border-line first:border-t-0">
                    <button type="button" aria-pressed={i === reading} onClick={() => pick(r.version)} className={`flex w-full cursor-pointer flex-col gap-1 px-3.5 py-2.5 text-left hover:bg-raise ${i === reading ? "bg-tint" : ""} ${FOCUS}`}>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="rn-tag">v{r.version}</span>
                        <span className="text-[11px] whitespace-nowrap text-ink2">{releaseDate(r.date)}</span>
                      </span>
                      <span className="leading-[17px] font-medium text-ink">{r.title}</span>
                      <span className="text-[11px] text-ink2">{plural(r.changes.length, "change")}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <article ref={article} tabIndex={0} aria-label={`v${listed[reading].version}`} className={`min-w-0 flex-1 overflow-y-auto px-6 pt-5 pb-7 ${FOCUS}`}>
                <Article release={listed[reading]} />
              </article>
            </div>
          </div>
        )}

        {layout === "kinds" && (
          <div role="group" aria-label="Changes by kind" tabIndex={0} className={`flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-(--tools-room) ${FOCUS}`}>
            {KINDS.filter((k) => kind === "all" || kind === k.kind).map((k) => {
              const rows = visible.flatMap((r) => r.changes.filter((c) => c.kind === k.kind).map((change) => ({ release: r, change })));
              return (
                <section key={k.kind} aria-label={k.label} className="flex w-80 shrink-0 flex-col overflow-clip rounded-lg border border-line bg-panel text-xs">
                  <header className="flex min-h-10 shrink-0 items-center justify-between border-b border-line px-3.5">
                    <h2 className="font-semibold text-ink">{k.label}</h2>
                    <span className="text-[11px] text-ink2">{rows.length}</span>
                  </header>
                  <ul className="min-h-0 flex-1 overflow-y-auto">
                    {rows.map(({ release: r, change }, i) => {
                      const on = showDetails && picked?.version === r.version && picked.note === change.text;
                      return (
                        <li key={`${r.version}-${i}`} className="border-t border-line first:border-t-0">
                          <button type="button" aria-pressed={on} onClick={() => pick(r.version, change.text)} className={`flex w-full cursor-pointer flex-col gap-1.5 px-3.5 py-2.5 text-left hover:bg-raise ${on ? "bg-tint" : ""} ${FOCUS}`}>
                            <span className="leading-[18px] text-ink [overflow-wrap:anywhere]">
                              <SiteText>{change.text}</SiteText>
                            </span>
                            <span className="text-[11px] text-ink2">
                              v{r.version}, {releaseDate(r.date, { month: "short", day: "numeric" })}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                    {rows.length === 0 && <li className="px-4 py-8 text-center text-ink2">None in these releases.</li>}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </Frame>
    </>
  );
}

function Steps({ label, atStart, atEnd, onNewer, onOlder }: { label: string; atStart: boolean; atEnd: boolean; onNewer: () => void; onOlder: () => void }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <button type="button" disabled={atStart} onClick={onNewer} className="rn-btn rn-btn-sm">
        <ChevronLeft aria-hidden /> Newer
      </button>
      <span role="status" className="whitespace-nowrap text-ink2">
        {label}
      </span>
      <button type="button" disabled={atEnd} onClick={onOlder} className="rn-btn rn-btn-sm">
        Older <ChevronRight aria-hidden />
      </button>
    </div>
  );
}

function PageSteps({ at, pages, onPage }: { at: number; pages: number; onPage: (page: number) => void }) {
  return <Steps label={`Page ${at + 1} of ${pages}`} atStart={at === 0} atEnd={at >= pages - 1} onNewer={() => onPage(at - 1)} onOlder={() => onPage(at + 1)} />;
}

function Note({ change }: { change: Change }) {
  return (
    <li className="grid grid-cols-[64px_minmax(0,1fr)] items-baseline gap-2.5 py-[7px]">
      <span className={`font-medium ${TONE[change.kind]}`}>{LABEL[change.kind]}</span>
      <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
        <SiteText>{change.text}</SiteText>
      </p>
    </li>
  );
}

function TimelineRelease({ release, gap, on, onPick }: { release: Release; gap: string; on: boolean; onPick: () => void }) {
  return (
    <li className="grid grid-cols-[82px_18px_minmax(0,1fr)] gap-3 text-xs">
      {/* The date and its dot stay beside a long release while it scrolls past. */}
      <div className="sticky top-0 flex flex-col self-start pt-3 text-right">
        <span className="font-medium text-ink">{releaseDate(release.date, { month: "short", day: "numeric" })}</span>
        <span className="text-[11px] text-ink2">{releaseDate(release.date, { year: "numeric" })}</span>
      </div>
      <span aria-hidden className={`sticky top-3 mt-3 h-[18px] w-[18px] self-start rounded-full border-4 border-bg outline-2 ${on ? "bg-acc outline-acc" : "bg-ink3 outline-line2"}`} />
      <div className="min-w-0">
        <section aria-label={`v${release.version}`} className={`rounded-lg border bg-panel ${on ? "border-acc" : "border-line"}`}>
          <div className="flex items-start gap-3 border-b border-line px-4 py-2">
            <h2 className="min-w-0 flex-1">
              <button type="button" aria-pressed={on} onClick={onPick} className={`flex w-full cursor-pointer items-start gap-2 rounded-sm text-left hover:text-acc-ink ${FOCUS}`}>
                <span className="rn-tag shrink-0">v{release.version}</span>
                <span className="min-w-0 text-[13px] leading-5 font-semibold [overflow-wrap:anywhere]">{release.title}</span>
              </button>
            </h2>
            <span className="shrink-0 text-[11px] leading-5 whitespace-nowrap text-ink2">{plural(release.changes.length, "change")}</span>
          </div>
          <ul className="px-4 pt-1 pb-2">
            {release.changes.map((change, i) => (
              <Note key={i} change={change} />
            ))}
          </ul>
        </section>
        <p className="pt-2 pb-3 text-[11px] text-ink2">{gap}</p>
      </div>
    </li>
  );
}

function Article({ release }: { release: Release }) {
  return (
    <div className="flex max-w-[720px] flex-col gap-5">
      <header>
        <p className="flex flex-wrap items-center gap-2 text-ink2">
          <span className="rn-tag">v{release.version}</span>
          <span>{releaseDate(release.date)}</span>
          <span>{gapLabel(RELEASES, release.version)}</span>
        </p>
        <h2 className="mt-1.5 text-[20px] leading-[26px] font-semibold text-ink [overflow-wrap:anywhere]">{release.title}</h2>
      </header>
      {KINDS.map((k) => {
        const notes = release.changes.filter((c) => c.kind === k.kind);
        if (!notes.length) return null;
        return (
          <section key={k.kind} aria-label={k.label}>
            <h3 className="mb-2 flex items-center gap-2 font-medium">
              <span className={TONE[k.kind]}>{k.label}</span>
              <span className="font-normal text-ink2">{notes.length}</span>
            </h3>
            <ul className="flex flex-col gap-2.5">
              {notes.map((change, i) => (
                <li key={i} className="max-w-[68ch] text-[13px] leading-5 text-ink [overflow-wrap:anywhere]">
                  <SiteText>{change.text}</SiteText>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function ReleaseDetails({ release, note, onRead, onClose }: { release: Release; note: string | null; onRead: () => void; onClose?: () => void }) {
  const gap = daysSince(RELEASES, release.version);
  const most = Math.max(1, ...KINDS.map((k) => countOf(release, k.kind)));
  const change = note === null ? undefined : release.changes.find((c) => c.text === note);
  const rows: [string, string][] = [
    ["Released", releaseDate(release.date)],
    ["Changes", String(release.changes.length)],
    ["Since the one before", !gap ? "First release" : gap.days === 0 ? "Same day" : plural(gap.days, "day")],
  ];
  return (
    <div className="text-xs [&>section]:border-b [&>section]:border-line [&>section]:px-4 [&>section]:py-3 [&>section:last-child]:border-b-0">
      <section className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] text-ink2">v{release.version}</p>
          <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{release.title}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
            <X aria-hidden />
          </button>
        )}
      </section>
      {change && (
        <section>
          <h2 className={`mb-1.5 font-semibold ${TONE[change.kind]}`}>{LABEL[change.kind]}</h2>
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
            <SiteText>{change.text}</SiteText>
          </p>
        </section>
      )}
      <section>
        <h2 className="mb-2.5 font-semibold text-ink">Release</h2>
        <dl className="flex flex-col gap-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
              <dt className="text-ink2">{label}</dt>
              <dd className="text-right text-ink tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h2 className="mb-2.5 font-semibold text-ink">What changed</h2>
        <ul className="flex flex-col gap-2.5">
          {KINDS.map((k) => {
            const n = countOf(release, k.kind);
            return (
              <li key={k.kind}>
                <div className="mb-1 flex justify-between gap-2">
                  <span className="text-ink">{k.label}</span>
                  <span className="text-ink2 tabular-nums">{n}</span>
                </div>
                <span aria-hidden className="block h-1.5 overflow-hidden rounded-sm bg-raise">
                  <span className="block h-full rounded-r-sm bg-s1" style={{ width: `${(n / most) * 100}%` }} />
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="font-semibold text-ink">Actions</h2>
        <button type="button" onClick={onRead} className="rn-btn w-full">
          Read it on its own
        </button>
        <Link href="/settings/system" className="rn-btn w-full">
          Open System status
        </Link>
      </section>
    </div>
  );
}
