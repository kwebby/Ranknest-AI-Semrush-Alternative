"use client";

/**
 * The business's own website, the Overview's Website tab: the local searches its site shows for (Search
 * Console) and the visits Google Maps and the business profile send it (Analytics). Free and read-only, from
 * the user's Google account (GET /api/local/website). Each half has its own empty state, so a site without
 * Analytics still shows its searches. Local searches can be followed as keywords in one click; followed
 * keywords are the ones Map grid and Rank tracking scan.
 *
 * It fills the page's height: the two halves sit side by side at equal height, each with one row of totals,
 * a short chart, and its table in its own scroll box below (with a switch when there's more than one table).
 * In windows 1100 px wide or less the halves stack, each a fixed height, and the page scrolls.
 *
 * Mount (OverviewPage): <WebsiteData business={business} save={save} />, with `save` from useBusiness.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { BarChart3, CalendarDays, FileText, Info, RefreshCw, Route, Search } from "lucide-react";
import { AreaChart } from "@/components/charts/Viz";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { BusinessPatch, LocalBusiness } from "@/lib/local/types";
import { CONTACT_WORD, REASON_WORD, type GaPart, type GscPart, type LocalQueryRow, type WebsiteData as Data } from "@/lib/local/website";
import { businessHref } from "../href";
import { Busy, Button, Card, CardHead, FOCUS, IconButton, LINK, Notice, Spinner } from "../ui";

/** The most keywords a business follows (PATCH /api/local/businesses/[id] keeps 50). */
export const KEYWORD_LIMIT = 50;

const n = (v: number) => Math.round(v).toLocaleString("en-US");
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const span = (w: { start: string; end: string }) => `${day(w.start)} – ${day(w.end)}`;
const pct = (v: number) => `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`;

/** A change as an arrow and words, never colour alone. Position: lower is better. */
export function Change({ now, before, position = false, unit = "" }: { now: number; before: number | null; position?: boolean; unit?: string }) {
  if (before === null) return <span className="text-ink3">New</span>;
  const diff = position ? before - now : now - before;
  const shown = position ? Math.abs(before - now).toFixed(1) : n(Math.abs(now - before));
  if (Math.abs(diff) < (position ? 0.05 : 0.5)) return <span className="text-ink2">No change</span>;
  const up = diff > 0;
  return (
    <span className={`whitespace-nowrap tabular-nums ${up ? "text-acc-ink" : "text-bad"}`}>
      <span aria-hidden>{up ? "▲" : "▼"}</span> {shown}
      {unit}
      <span className="sr-only">{position ? (up ? " places better" : " places worse") : up ? " more" : " fewer"}</span>
    </span>
  );
}

/** A total's change on the period before, as a percentage with an arrow and words. */
function Delta({ now, before }: { now: number; before: number }) {
  if (before <= 0) return <span className="text-ink3">{now > 0 ? "new" : "none before"}</span>;
  const p = Math.round(((now - before) / before) * 100);
  if (p === 0) return <span className="text-ink2">no change</span>;
  return (
    <span className={`whitespace-nowrap ${p > 0 ? "text-acc-ink" : "text-bad"}`}>
      <span aria-hidden>{p > 0 ? "▲" : "▼"}</span> {Math.abs(p)}%<span className="sr-only">{p > 0 ? " up" : " down"} on the period before</span>
    </span>
  );
}

/** One compact row of totals: tiles stretch to fill it, and wrap to a second row only when there's no room. */
function Tiles({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex shrink-0 flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line text-xs [&>div]:flex-[1_1_120px]">
      {children}
    </section>
  );
}

function Tile({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col justify-center gap-0.5 bg-panel px-3 py-2">
      <span className="truncate text-[11px] leading-4 text-ink2">{label}</span>
      <span className="flex min-w-0 items-baseline gap-2">
        <b className="text-[18px] leading-6 font-semibold text-ink tabular-nums">{value}</b>
        {note && <span className="min-w-0 truncate text-[11px] leading-4 text-ink2">{note}</span>}
      </span>
    </div>
  );
}

/**
 * A table's own scroll box, filling what's left of its half. Headers stay in view, and cells are a little
 * narrower than the app's tables so a row fits on one line. `relative`: the screen-reader words in its rows
 * are placed inside it, so they can't make the page itself scroll.
 */
function TableBox({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-[120px] flex-1 overflow-auto rounded-md border border-line [&_td]:px-2 [&_th]:px-2 [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-[1]">
      {children}
    </div>
  );
}

/** Why a half can't show anything, and where to fix it. */
function Unavailable({ reason, message, icon: Icon }: { reason: string; message: string; icon: typeof Search }) {
  const fix = reason === "not_connected" || reason === "no_scope" || reason === "no_access";
  return (
    <div className="flex flex-1 flex-col items-start gap-2 rounded-md border border-dashed border-line2 px-3.5 py-4 text-ink2">
      <StatusMark tone="off">{reason === "error" ? "Couldn't read it" : "Not available"}</StatusMark>
      <p className="max-w-[60ch] leading-[18px]">
        <Icon className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />
        {message}
      </p>
      {fix && (
        <Link href="/properties" className="rn-btn rn-btn-sm">
          Open Properties
        </Link>
      )}
    </div>
  );
}

/** Clicks per search, one bar each (one measure, one colour), one line per search. The table has every number. */
function QueryBars({ rows }: { rows: LocalQueryRow[] }) {
  const top = rows.slice(0, 8);
  const peak = Math.max(1, ...top.map((r) => r.clicks));
  return (
    <ul role="img" aria-label={`Clicks from local searches: ${top.map((r) => `${r.query} ${n(r.clicks)}`).join(", ")}`} className="flex shrink-0 flex-col gap-1">
      {top.map((r) => (
        <li key={r.query} className="grid grid-cols-[minmax(0,38%)_minmax(0,1fr)_3.5em] items-center gap-2 leading-4" title={`${r.query}: ${n(r.clicks)} clicks, ${n(r.impressions)} impressions`}>
          <span className="truncate text-ink">{r.query}</span>
          <span className="h-2 overflow-hidden rounded-sm bg-raise" aria-hidden>
            <span className="block h-full rounded-sm" style={{ width: `${Math.max(2, (r.clicks / peak) * 100)}%`, backgroundColor: "var(--s1)" }} />
          </span>
          <span className="text-right tabular-nums text-ink2">{n(r.clicks)}</span>
        </li>
      ))}
    </ul>
  );
}

function Reasons({ row }: { row: LocalQueryRow }) {
  return (
    <>
      {row.reasons.map((r) =>
        r === "place" ? (
          row.places.map((p) => (
            <span key={`p-${p}`} className="rn-tag" title="Names the business's town, region or postcode">
              {p}
            </span>
          ))
        ) : (
          <span key={r} className="rn-tag">
            {REASON_WORD[r]}
          </span>
        ),
      )}
    </>
  );
}

export function LocalSearches({ part, business, save }: { part: GscPart; business: LocalBusiness; save: (patch: BusinessPatch) => Promise<boolean> }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ added: string[]; left: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const followed = useMemo(() => new Set(business.keywords.map((k) => k.toLowerCase())), [business.keywords]);

  if (!part.ok) return <Unavailable reason={part.reason} message={part.message} icon={Search} />;
  const rows = part.rows.map((r) => ({ ...r, tracked: followed.has(r.query.toLowerCase()) }));
  const open = rows.filter((r) => !r.tracked);
  const room = Math.max(0, KEYWORD_LIMIT - business.keywords.length);
  const t = part.totals;

  async function track() {
    const want = [...picked].filter((q) => !followed.has(q.toLowerCase()));
    const fit = want.slice(0, room);
    if (!fit.length) return;
    setBusy(true);
    setProblem(null);
    const ok = await save({ keywords: [...business.keywords, ...fit] });
    setBusy(false);
    if (!ok) {
      setProblem("Couldn't save the keywords. Try again.");
      return;
    }
    setSaid({ added: fit, left: want.length - fit.length });
    setPicked(new Set());
  }

  const words = [...part.terms.places, "“near me”", ...part.terms.categories.slice(0, 3).map((c) => `“${c}”`), "hours, the address or directions"];
  const note = <p className="text-[11px] leading-4 text-ink2">Local means the search names {words.join(", ")}.</p>;

  return (
    <>
      <Tiles label="Local searches, totals">
        <Tile label="Clicks" value={n(t.clicks)} note={<Delta now={t.clicks} before={t.before.clicks} />} />
        <Tile label="Impressions" value={n(t.impressions)} note={<Delta now={t.impressions} before={t.before.impressions} />} />
        <Tile label="Avg position" value={t.impressions ? t.position.toFixed(1) : "—"} note={`CTR ${t.impressions ? pct(t.ctr) : "—"}`} />
        <Tile label="Share of site clicks" value={part.siteClicks ? pct(t.clicks / part.siteClicks) : "—"} note={`of ${n(part.siteClicks)}`} />
      </Tiles>
      {!rows.length ? (
        <div className="flex-1 rounded-md border border-dashed border-line2 px-3.5 py-4 text-ink2">
          <StatusMark tone="off">No local searches</StatusMark>
          <p className="mt-1.5 max-w-[60ch]">None of the searches the site showed for in these 28 days look local for {business.name}. Keywords you add on this page are still scanned on Map grid.</p>
          <div className="mt-2">{note}</div>
        </div>
      ) : (
        <>
          <QueryBars rows={rows} />
          <TableBox>
            <table className="rn-tbl">
              <caption className="sr-only">Local searches, {span(part.window)}, against {span(part.previous)}</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-8">
                    <span className="sr-only">Pick to track</span>
                  </th>
                  <th scope="col">Search</th>
                  <th scope="col" className="text-right">Clicks</th>
                  <th scope="col" className="text-right">Change</th>
                  <th scope="col" className="text-right">Impr.</th>
                  <th scope="col" className="text-right">CTR</th>
                  <th scope="col" className="text-right">Position</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.query}>
                    <td>
                      {r.tracked ? (
                        <span className="sr-only">Tracked</span>
                      ) : (
                        <input
                          type="checkbox"
                          className={`size-3.5 accent-[var(--acc)] ${FOCUS}`}
                          aria-label={`Track “${r.query}”`}
                          checked={picked.has(r.query)}
                          onChange={(e) =>
                            setPicked((was) => {
                              const next = new Set(was);
                              if (e.target.checked) next.add(r.query);
                              else next.delete(r.query);
                              return next;
                            })
                          }
                        />
                      )}
                    </td>
                    <td className="min-w-[200px] py-1">
                      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                        <span className="text-ink">{r.query}</span>
                        {r.tracked && <StatusMark tone="ok">Tracked</StatusMark>}
                        <Reasons row={r} />
                      </span>
                    </td>
                    <td className="text-right tabular-nums">{n(r.clicks)}</td>
                    <td className="text-right">
                      <Change now={r.clicks} before={r.before?.clicks ?? null} />
                    </td>
                    <td className="text-right tabular-nums">{n(r.impressions)}</td>
                    <td className="text-right tabular-nums">{pct(r.ctr)}</td>
                    <td className="text-right">
                      <span className="inline-flex items-center justify-end gap-2 tabular-nums">
                        {r.position.toFixed(1)}
                        {r.before && <Change now={r.position} before={r.before.position} position />}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div className="min-w-0 flex-[1_1_220px]">{note}</div>
            <div className="flex flex-wrap items-center gap-2">
              {open.length > 0 && (
                <Button size="sm" variant="quiet" onClick={() => setPicked((was) => (was.size === open.length ? new Set() : new Set(open.map((r) => r.query))))}>
                  {picked.size === open.length ? "Clear" : open.length === 1 ? "Pick the one not tracked" : `Pick all ${open.length} not tracked`}
                </Button>
              )}
              <Button variant="primary" size="sm" disabled={!picked.size || busy || room === 0} onClick={() => void track()} title={room === 0 ? `${business.name} already follows ${KEYWORD_LIMIT} keywords` : undefined}>
                {busy ? <Spinner className="size-3.5" /> : null}
                {picked.size ? `Track ${picked.size} ${picked.size === 1 ? "keyword" : "keywords"}` : "Track these keywords"}
              </Button>
            </div>
          </div>
          {picked.size > room && <Notice>{`A business follows up to ${KEYWORD_LIMIT} keywords, and ${business.name} has room for ${room} more. Only the first ${room} picked are added.`}</Notice>}
          {problem && <Notice tone="bad">{problem}</Notice>}
          {said && (
            <p role="status" className="shrink-0 rounded-md border border-line2 bg-raise px-3 py-1.5 text-ink">
              <StatusMark tone="ok">Tracking</StatusMark> {said.added.map((k) => `“${k}”`).join(", ")}
              {said.left > 0 ? ` (${said.left} didn't fit)` : ""}. Scan them on{" "}
              <Link href={businessHref(business.id, "grid")} className={LINK}>Map grid</Link> and follow them on{" "}
              <Link href={businessHref(business.id, "tracking")} className={LINK}>Rank tracking</Link>.
            </p>
          )}
        </>
      )}
    </>
  );
}

type GaTable = "weeks" | "sources" | "pages";
const GA_TABLES = [
  { value: "weeks" as const, label: "Weeks", icon: CalendarDays },
  { value: "sources" as const, label: "Sources", icon: Route },
  { value: "pages" as const, label: "Pages", icon: FileText },
];

function PagesTable({ part, host }: { part: Extract<GaPart, { ok: true }>; host: string | null }) {
  if (!part.pages.length) return <p className="px-3 py-2.5 text-ink2">No visits started on a contact, booking or “find us” page in these 28 days.</p>;
  return (
    <table className="rn-tbl">
      <caption className="sr-only">Visits that started on contact, booking and find-us pages in the last 28 days, against the 28 days before</caption>
      <thead>
        <tr>
          <th scope="col">Page</th>
          <th scope="col">Kind</th>
          <th scope="col" className="text-right">Visits</th>
          <th scope="col" className="text-right">Change</th>
          <th scope="col" className="text-right">Key events</th>
        </tr>
      </thead>
      <tbody>
        {part.pages.map((p) => (
          <tr key={p.page}>
            <td className="max-w-[260px]">
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                <SiteIcon site={host} />
                <span className="truncate">{p.page}</span>
              </span>
            </td>
            <td>{CONTACT_WORD[p.kind]}</td>
            <td className="text-right tabular-nums">{n(p.visits)}</td>
            <td className="text-right">
              <Change now={p.visits} before={p.before || null} />
            </td>
            <td className="text-right tabular-nums">{n(p.keyEvents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function MapsVisits({ part, host }: { part: GaPart; host: string | null }) {
  const [table, setTable] = useState<GaTable>("weeks");
  if (!part.ok) return <Unavailable reason={part.reason} message={part.message} icon={BarChart3} />;
  const any = part.weeks.some((w) => w.visits > 0);
  const points = part.weeks.map((w) => ({ date: w.start, visits: w.visits, keyEvents: w.keyEvents }));
  const rule = (
    <p className="shrink-0 text-[11px] leading-4 text-ink2">
      Counted as Maps: a source with maps.google or google.com/maps, or a source or medium tagged gbp, gmb or google_business_profile.
    </p>
  );
  return (
    <>
      <Tiles label="Visits from Google Maps, totals">
        <Tile label="Visits, last 4 weeks" value={n(part.recent.visits)} note={<Delta now={part.recent.visits} before={part.recent.before} />} />
        <Tile label="Key events, 4 weeks" value={part.keyEventsSeen ? n(part.recent.keyEvents) : "—"} note={part.keyEventsSeen ? "from these visits" : "none recorded"} />
        <Tile label="Share of all visits" value={part.share === null ? "—" : pct(part.share)} note="last 28 days" />
      </Tiles>
      {!any ? (
        <>
          <div className="shrink-0 rounded-md border border-dashed border-line2 px-3.5 py-3 text-ink2">
            <StatusMark tone="off">No visits from Maps found</StatusMark>
            <p className="mt-1.5 max-w-[64ch] leading-[18px]">
              Analytics shows no visits from Google Maps or the business profile in these 12 weeks. Google sends most profile clicks as “google / organic”, so tag the website link on the profile:
              add <code className="rounded-sm bg-sunk px-1">?utm_source=gbp&amp;utm_medium=organic</code> to it, and they&apos;re counted here from then on.
            </p>
          </div>
          <h4 className="shrink-0 text-[11px] font-medium text-ink2">Contact, booking and “find us” pages, last 28 days</h4>
          <TableBox>
            <PagesTable part={part} host={host} />
          </TableBox>
          {rule}
        </>
      ) : (
        <>
          <div className={`grid shrink-0 gap-3 ${part.keyEventsSeen ? "grid-cols-2" : "grid-cols-1"}`}>
            <div className="min-w-0">
              <h4 className="mb-0.5 text-[11px] font-medium text-ink2">Visits by week</h4>
              <AreaChart points={points} series={[{ key: "visits", label: "Visits", color: "var(--s1)" }]} height={150} />
            </div>
            {part.keyEventsSeen && (
              <div className="min-w-0">
                <h4 className="mb-0.5 text-[11px] font-medium text-ink2">Key events by week</h4>
                <AreaChart points={points} series={[{ key: "keyEvents", label: "Key events", color: "var(--s2)" }]} height={150} />
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <Segmented label="Table" size="sm" options={GA_TABLES} value={table} onChange={setTable} />
            <span className="text-[11px] text-ink2">{table === "pages" ? "Contact, booking and “find us” pages, last 28 days" : table === "sources" ? "Where the 12 weeks' visits came from" : "12 weeks, newest first"}</span>
          </div>
          <TableBox>
            {table === "weeks" && (
              <table className="rn-tbl">
                <caption className="sr-only">Visits from Google Maps and the business profile, by week</caption>
                <thead>
                  <tr>
                    <th scope="col">Week</th>
                    <th scope="col" className="text-right">Visits</th>
                    <th scope="col" className="text-right">Key events</th>
                  </tr>
                </thead>
                <tbody>
                  {[...part.weeks].reverse().map((w) => (
                    <tr key={w.start}>
                      <td>{span(w)}</td>
                      <td className="text-right tabular-nums">{n(w.visits)}</td>
                      <td className="text-right tabular-nums">{part.keyEventsSeen ? n(w.keyEvents) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {table === "sources" && (
              <table className="rn-tbl">
                <caption className="sr-only">Where those visits came from</caption>
                <thead>
                  <tr>
                    <th scope="col">Source / medium</th>
                    <th scope="col" className="text-right">Visits</th>
                    <th scope="col" className="text-right">Key events</th>
                  </tr>
                </thead>
                <tbody>
                  {part.sources.map((s) => (
                    <tr key={`${s.source}/${s.medium}`}>
                      <td>
                        {s.source} / {s.medium}
                      </td>
                      <td className="text-right tabular-nums">{n(s.visits)}</td>
                      <td className="text-right tabular-nums">{n(s.keyEvents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {table === "pages" && <PagesTable part={part} host={host} />}
          </TableBox>
          {rule}
        </>
      )}
    </>
  );
}

function Half({ id, title, sub, children }: { id: string; title: string; sub: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-h-0 min-w-0 flex-col gap-2 max-[1100px]:h-[560px]">
      <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-3">
        <h3 id={id} className="text-[13px] font-semibold text-ink">
          {title}
        </h3>
        <p className="min-w-0 truncate text-[11px] text-ink2">{sub}</p>
      </div>
      {children}
    </section>
  );
}

export function WebsiteData({ business, save }: { business: LocalBusiness; save: (patch: BusinessPatch) => Promise<boolean> }) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    async (force = false) => {
      setLoading(true);
      setProblem(null);
      try {
        const res = await fetch(`/api/local/website?business=${encodeURIComponent(business.id)}${force ? "&force=1" : ""}`, { cache: "no-store" });
        const json = (await res.json()) as Data & { error?: string };
        if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
        setData(json);
      } catch (err) {
        setProblem(`Couldn't read the website's data: ${(err as Error).message}`);
      } finally {
        setLoading(false);
      }
    },
    [business.id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const host = data?.host ?? null;
  const gscWindow = data?.gsc.ok ? `Search Console, ${span(data.gsc.window)} vs the 28 days before` : "Search Console";
  const gaWindow = data?.ga.ok ? `Analytics: ${data.ga.gaProperty.displayName}, 12 weeks to ${day(data.ga.window.end)}` : "Analytics";

  return (
    <Card as="section" padded={false} aria-labelledby="website-head" className="flex min-h-[480px] flex-1 flex-col max-[1100px]:flex-none">
      <CardHead
        id="website-head"
        title={
          <span className="inline-flex items-center gap-1.5">
            Your website
            {host && (
              <span className="inline-flex items-center gap-1 font-normal text-ink2">
                <SiteIcon site={host} /> {host}
              </span>
            )}
          </span>
        }
      >
        <span className="flex items-center gap-2 text-[11px] text-ink2">
          Free, from your Google account
          <IconButton label="Read again from Google" disabled={loading} onClick={() => void load(true)}>
            {loading ? <Spinner className="size-3.5" /> : <RefreshCw aria-hidden />}
          </IconButton>
        </span>
      </CardHead>
      {data?.siteMatches === null && data.business.domain && host && (
        <p className="flex shrink-0 items-start gap-1.5 border-b border-line px-4 py-2 text-[11px] leading-4 text-ink2">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0">
            <SiteText untrusted>{`${data.business.name}'s website on Google Maps is ${data.business.domain}, but it's filed under ${host}. These are ${host}'s numbers.`}</SiteText>
          </span>
        </p>
      )}
      {problem && (
        <div className="px-4 pt-3">
          <Notice tone="bad">{problem}</Notice>
        </div>
      )}
      {!data ? (
        loading ? (
          <div className="px-4">
            <Busy>Reading Search Console and Analytics…</Busy>
          </div>
        ) : null
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-x-5 gap-y-6 p-4 max-[1100px]:grid-cols-1">
          <Half id="website-gsc" title="Local searches" sub={gscWindow}>
            <LocalSearches part={data.gsc} business={business} save={save} />
          </Half>
          <Half id="website-ga" title="Visits from Google Maps" sub={gaWindow}>
            <MapsVisits part={data.ga} host={host} />
          </Half>
        </div>
      )}
    </Card>
  );
}
