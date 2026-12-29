"use client";

/**
 * A business's overview: what Google shows about it, the keywords the other tabs use, what's been bought
 * for it so far, and what keeping it all current would cost a month (worked out from DataForSEO's list
 * prices, nothing sent).
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { Bot, Globe, Grid3x3, History, KeySquare, LayoutDashboard, LineChart, MessageSquareQuote, Plus, Store, Swords, X } from "lucide-react";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { BUSINESS_INFO_PRICE, GOOGLE_MAPS_PRICE, GOOGLE_REVIEWS_PRICE, LLM_SCRAPER_PRICE, GOOGLE_AI_MODE_PRICE, PRICES_CHECKED } from "@/lib/dataforseo/prices";
import type { BusinessPatch, LocalBusiness, LocalRunKind, LocalRunSummary } from "@/lib/local/types";
import { LocalShell, LocalWaiting, businessHref } from "./LocalShell";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { Button, Card, CardHead, Facts, FOCUS, LINK, Notice, Stars, timeAgo, usd } from "./ui";
import { useBusiness } from "./useBusiness";
import { AiEngines, KeywordTrend, ReviewMonths, WhereYouWin } from "./overview/OverviewCharts";
import { PresencePanel } from "./overview/PresencePanel";
import { usePresence } from "./overview/usePresence";
import { NapCard } from "./overview/NapCard";
import { WebsiteData } from "./overview/WebsiteData";
import { TimelineBar } from "./timeline/TimelineBar";

const KIND: Record<LocalRunKind, { label: string; section: string; icon: typeof Grid3x3 }> = {
  grid: { label: "Map grid scan", section: "grid", icon: Grid3x3 },
  spot: { label: "Spot check", section: "grid", icon: Grid3x3 },
  neighbours: { label: "Nearby businesses", section: "competitors", icon: Swords },
  info: { label: "Profile check", section: "competitors", icon: Swords },
  gaps: { label: "Keyword gaps", section: "keywords", icon: KeySquare },
  ai: { label: "AI check", section: "ai", icon: Bot },
  reviews: { label: "Reviews", section: "reviews", icon: MessageSquareQuote },
};

const STATUS: Record<LocalRunSummary["status"], [StatusTone, string]> = {
  running: ["mid", "Running"],
  done: ["ok", "Done"],
  failed: ["bad", "Failed"],
  interrupted: ["bad", "Stopped"],
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Keyword ideas from the business itself: free, nothing is looked up. */
function ideasFor(b: LocalBusiness): string[] {
  const cat = (b.category ?? "").toLowerCase();
  if (!cat) return [];
  const city = (b.city ?? "").toLowerCase();
  return [cat, `${cat} near me`, city && `${cat} ${city}`, city && `best ${cat} in ${city}`, ...b.categories.slice(1, 3).map((c) => c.toLowerCase())]
    .filter((k): k is string => !!k)
    .filter((k) => !b.keywords.includes(k));
}

function Keywords({ business, save }: { business: LocalBusiness; save: (keywords: string[]) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const put = async (next: string[]) => {
    setBusy(true);
    await save(next);
    setBusy(false);
  };
  const add = (k: string) => {
    const clean = k.replace(/\s+/g, " ").trim().toLowerCase();
    if (!clean || business.keywords.includes(clean)) return;
    void put([...business.keywords, clean]);
  };
  const ideas = ideasFor(business);
  return (
    <Card as="section" padded={false} aria-labelledby="kw-head" className="flex flex-col">
      <CardHead id="kw-head" title="Keywords">
        <span className="text-[11px] text-ink2">Map grid, keyword gaps and AI checks start from these</span>
      </CardHead>
      <div className="flex flex-col gap-3 p-4">
        {business.keywords.length ? (
          <ul className="flex flex-wrap gap-1.5" aria-label="Keywords followed">
            {business.keywords.map((k) => (
              <li key={k} className="inline-flex items-center gap-1 rounded-md border border-line2 bg-raise py-0.5 pr-0.5 pl-2">
                {k}
                <button type="button" aria-label={`Remove ${k}`} title={`Remove ${k}`} disabled={busy} onClick={() => void put(business.keywords.filter((x) => x !== k))} className={`rounded-sm p-0.5 text-ink2 hover:text-ink ${FOCUS}`}>
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink2">No keywords yet. Add what customers type into Google Maps to find a business like this one.</p>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add(text);
            setText("");
          }}
        >
          <input className="rn-in flex-1" value={text} onChange={(e) => setText(e.target.value)} aria-label="New keyword" placeholder="A keyword, like a service and the town" maxLength={120} />
          <Button type="submit" disabled={!text.trim() || busy || business.keywords.length >= 50}>
            <Plus className="size-3.5" aria-hidden /> Add
          </Button>
        </form>
        {ideas.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink2">Ideas:</span>
            {ideas.map((k) => (
              <button key={k} type="button" className="rn-chip" disabled={busy} onClick={() => add(k)}>
                <Plus className="size-3" aria-hidden /> {k}
              </button>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

/** What keeping this business current would cost a month, from list prices. */
function MonthlyCost({ business }: { business: LocalBusiness }) {
  const [size, setSize] = useState(7);
  const [per, setPer] = useState<"weekly" | "monthly">("weekly");
  const [how, setHow] = useState<"standard" | "live">("standard");
  const [competitors, setCompetitors] = useState(5);
  const [prompts, setPrompts] = useState(10);
  const keywords = Math.max(1, business.keywords.length);
  const times = per === "weekly" ? 4.33 : 1;
  const rows = useMemo(() => {
    const reviewPrice = how === "live" ? GOOGLE_REVIEWS_PRICE.priority : GOOGLE_REVIEWS_PRICE.standard;
    return [
      { what: `Map grid: ${keywords} keyword${keywords === 1 ? "" : "s"} × ${size * size} points`, cost: keywords * size * size * GOOGLE_MAPS_PRICE[how] * times },
      { what: `Profile checks: you and ${competitors} competitor${competitors === 1 ? "" : "s"}`, cost: (competitors + 1) * BUSINESS_INFO_PRICE[how] * times },
      { what: `New reviews: you and ${competitors} competitors, 20 each`, cost: (competitors + 1) * 2 * reviewPrice * times },
      { what: `AI answers: ${prompts} prompts × ChatGPT, Gemini, AI Mode`, cost: prompts * (2 * LLM_SCRAPER_PRICE[how] + GOOGLE_AI_MODE_PRICE[how]) * times },
    ];
  }, [keywords, size, how, competitors, prompts, times]);
  const total = rows.reduce((s, r) => s + r.cost, 0);
  const field = "rn-in w-auto";
  return (
    <Card as="section" padded={false} aria-labelledby="cost-head" className="flex flex-col">
      <CardHead id="cost-head" title="What keeping it current costs">
        <span className="text-[11px] text-ink2">DataForSEO list prices, checked {PRICES_CHECKED}. Nothing is bought here.</span>
      </CardHead>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="rn-label">
            <span>Grid</span>
            <select className={field} value={size} onChange={(e) => setSize(Number(e.target.value))}>
              {[3, 5, 7, 9, 11, 13].map((n) => <option key={n} value={n}>{n} × {n}</option>)}
            </select>
          </label>
          <label className="rn-label">
            <span>How often</span>
            <select className={field} value={per} onChange={(e) => setPer(e.target.value as "weekly" | "monthly")}>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
            </select>
          </label>
          <label className="rn-label">
            <span>Speed</span>
            <select className={field} value={how} onChange={(e) => setHow(e.target.value as "standard" | "live")}>
              <option value="standard">Standard (within 45 min)</option>
              <option value="live">Live (seconds)</option>
            </select>
          </label>
          <label className="rn-label">
            <span>Competitors</span>
            <input className={`${field} w-20`} type="number" min={0} max={20} value={competitors} onChange={(e) => setCompetitors(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} />
          </label>
          <label className="rn-label">
            <span>AI prompts</span>
            <input className={`${field} w-20`} type="number" min={0} max={50} value={prompts} onChange={(e) => setPrompts(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} />
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="rn-tbl w-full">
            <thead>
              <tr><th scope="col">What</th><th scope="col" className="text-right">A month</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.what}><td>{r.what}</td><td className="text-right tabular-nums">{usd(r.cost)}</td></tr>
              ))}
              <tr><td className="font-semibold">Total</td><td className="text-right font-semibold tabular-nums">{usd(total)}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-ink2">Reviews are counted at 20 new ones per business each time. A first full pull of a business with 500 reviews costs about {usd(50 * GOOGLE_REVIEWS_PRICE.standard)} once.</p>
      </div>
    </Card>
  );
}

function Recent({ business, runs }: { business: LocalBusiness; runs: LocalRunSummary[] }) {
  return (
    <Card as="section" padded={false} aria-labelledby="recent-head" className="flex min-h-0 flex-col">
      <CardHead id="recent-head" title="Recent work">
        <span className="text-[11px] text-ink2">{runs.length ? `The newest ${Math.min(12, runs.length)} of ${runs.length}` : ""}</span>
      </CardHead>
      {!runs.length && <p className="px-4 py-3 text-ink2">Nothing bought for this business yet. Scans, review pulls and AI checks show here.</p>}
      {runs.length > 0 && (
      <div className="max-h-[calc(var(--page-h,900px)-230px)] min-h-0 flex-1 overflow-auto">
        <table className="rn-tbl w-full">
          <thead className="sticky top-0 z-[1]">
            <tr><th scope="col">What</th><th scope="col">For</th><th scope="col">Status</th><th scope="col" className="text-right">Cost</th><th scope="col">When</th></tr>
          </thead>
          <tbody>
            {runs.slice(0, 12).map((r) => {
              const k = KIND[r.kind];
              const [tone, word] = STATUS[r.status];
              return (
                <tr key={r.id}>
                  <td>
                    <Link href={businessHref(business.id, k?.section ?? "")} className={LINK}>{k?.label ?? r.kind}</Link>
                  </td>
                  <td className="max-w-[260px] truncate">{r.label}</td>
                  <td><StatusMark tone={tone}>{word}</StatusMark></td>
                  <td className="text-right tabular-nums">{r.cost === null ? "—" : usd(r.cost)}</td>
                  <td className="text-ink2">{timeAgo(r.createdAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
    </Card>
  );
}

type OverviewView = "summary" | "trends" | "listing" | "website" | "activity";

/** A row of small numbers: label, value, one short line; they stretch to fill the row. */
function Glance({ items }: { items: { label: string; value: string | number; note: string }[] }) {
  return (
    <section aria-label="This business at a glance" className="flex flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line text-xs">
      {items.map((t) => (
        <div key={t.label} className="flex min-w-0 flex-[1_1_150px] flex-col bg-panel px-3 py-1.5" title={`${t.label}: ${t.value}, ${t.note}`}>
          <span className="truncate text-[11px] leading-4 text-ink2">{t.label}</span>
          <b className="text-lg leading-6 font-semibold text-ink tabular-nums">{t.value}</b>
          <span className="truncate text-[11px] leading-4 text-ink2">{t.note}</span>
        </div>
      ))}
    </section>
  );
}

function OverviewBody({ business, runs, problem, save }: { business: LocalBusiness; runs: LocalRunSummary[]; problem: string | null; save: (patch: BusinessPatch) => Promise<boolean> }) {
  const p = usePresence(business, runs);
  const tabs: LocalTab<OverviewView>[] = [
    { key: "summary", label: "Summary", icon: LayoutDashboard, title: "Where things stand, and Play through every scan, review pull and AI check" },
    { key: "trends", label: "Trends", icon: LineChart, title: "Top 3 share, reviews, AI answers and where you win, over time" },
    { key: "listing", label: "Listing", icon: Store, title: "What Google Maps shows, your site's name, address and phone, and your keywords" },
    { key: "website", label: "Website", icon: Globe, title: "Local searches and Maps visits from your Google account" },
    { key: "activity", label: "Activity", icon: History, count: runs.length || null, title: "What's been bought for this business, and what keeping it current costs" },
  ];
  const [view, setView] = useLocalView(tabs, "summary");
  const latest = (kind: LocalRunKind) => runs.find((r) => r.kind === kind && r.status === "done")?.summary ?? null;
  const grid = latest("grid"), reviews = latest("reviews"), ai = latest("ai"), gaps = latest("gaps");
  const spent = runs.reduce((s, r) => s + (r.cost ?? 0), 0);
  const pct = (v: unknown) => (num(v) === null ? "—" : `${Math.round(num(v)! * 100)}%`);
  const timed = (view === "summary" || view === "trends") && p.steps.length > 0;

  return (
    <LocalShell
      business={business}
      tabs={
        <LocalTabs
          tabs={tabs}
          value={view}
          onChange={setView}
          label="Overview sections"
          aside={timed ? <TimelineBar compact tl={p.tl} labels={p.labels} details={p.details} label="Your local presence over time" /> : undefined}
        />
      }
    >
      {problem && <Notice tone="bad">{problem}</Notice>}
      {p.data.problem && (view === "summary" || view === "trends") && <Notice tone="bad">{p.data.problem}</Notice>}

      {view === "summary" && (
        <>
          <Glance
            items={[
              { label: "Google rating", value: business.rating === null ? "—" : business.rating.toFixed(1), note: business.reviews === null ? "No reviews yet" : `${business.reviews.toLocaleString("en-US")} reviews` },
              { label: "Top 3 on the map", value: pct(grid?.solv), note: grid ? `for “${String(grid.keyword ?? "")}”` : "No grid scan yet" },
              { label: "Named by AI", value: pct(ai?.share), note: ai ? `${num(ai.mentioned) ?? 0} of ${num(ai.answers) ?? 0} answers${num(ai.avgPosition) !== null ? `, #${num(ai.avgPosition)!.toFixed(1)} on average` : ""}` : "No AI check yet" },
              { label: "Reviews answered", value: pct(reviews?.responseRate), note: reviews ? `of ${num(reviews.count) ?? 0} read` : "No reviews read yet" },
              { label: "Keyword gaps", value: num(gaps?.gaps) ?? "—", note: gaps ? `against ${num(gaps.competitors) ?? 0} competitors` : "Not checked yet" },
              { label: "Spent here", value: usd(spent), note: `${runs.length} ${runs.length === 1 ? "run" : "runs"}` },
            ]}
          />
          <PresencePanel
            business={business}
            tl={p.tl}
            keywords={p.keywords}
            keyword={p.keyword}
            onKeyword={p.setKeyword}
            now={p.now}
            before={p.before}
            series={p.series}
            index={p.index}
            data={p.mapData}
            fromData={p.fromData}
            loadingScan={p.loadingScan}
          />
        </>
      )}

      {view === "trends" && (
        <div className="grid grid-cols-2 items-stretch gap-3 max-[1100px]:grid-cols-1">
          <KeywordTrend tracking={p.data.tracking} cursor={p.cursor} domain={p.domain} id={business.id} loading={p.data.loading} />
          <WhereYouWin tracking={p.data.tracking} scans={p.data.scans} cid={business.cid} cursor={p.cursor} id={business.id} loading={p.data.loading} />
          <ReviewMonths set={p.data.reviews} cursor={p.cursor ?? new Date(p.today).toISOString()} now={p.today} id={business.id} />
          <AiEngines history={p.data.history} cursor={p.cursor} domain={p.domain} id={business.id} loading={p.data.loading} />
        </div>
      )}

      {view === "listing" && (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_minmax(0,1fr)] items-stretch gap-3 max-[1300px]:grid-cols-2 max-[860px]:grid-cols-1">
          <Card as="section" padded={false} aria-labelledby="profile-head" className="flex flex-col">
            <CardHead id="profile-head" title="On Google Maps">
              <Stars rating={business.rating} reviews={business.reviews} />
            </CardHead>
            <div className="px-4 py-3">
              <Facts
                rows={[
                  ["Category", business.categories.join(", ") || "—"],
                  ["Address", business.address ?? "—"],
                  ["Phone", business.phone ?? "—"],
                  ["Website", business.domain ? <span className="inline-flex items-center gap-1.5"><SiteIcon site={business.domain} />{business.domain}</span> : "—"],
                  ["Claimed", business.claimed === null ? "Not known" : business.claimed ? "Yes" : "No: anyone can suggest edits"],
                  ["Photos", business.photos === null ? "—" : business.photos.toLocaleString("en-US")],
                  ["Now", business.openNow ?? "—"],
                  ["Searched from", business.locationName ?? "—"],
                ]}
              />
            </div>
          </Card>
          <div className="flex min-w-0 flex-col [&>section]:flex-1 max-[1300px]:order-3 max-[1300px]:col-span-2 max-[860px]:col-span-1">
            <NapCard business={business} />
          </div>
          <Keywords business={business} save={(keywords) => save({ keywords })} />
        </div>
      )}

      {view === "website" && <WebsiteData business={business} save={save} />}

      {view === "activity" && (
        <div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-stretch gap-3 max-[1100px]:grid-cols-1">
          <Recent business={business} runs={runs} />
          <MonthlyCost business={business} />
        </div>
      )}
    </LocalShell>
  );
}

export function OverviewPage({ id }: { id: string }) {
  const { business, runs, loading, problem, save } = useBusiness(id);
  if (!business) return <LocalWaiting id={id} loading={loading} />;
  return <OverviewBody business={business} runs={runs} problem={problem} save={save} />;
}
