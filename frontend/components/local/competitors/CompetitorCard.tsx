"use client";

/**
 * A competitor's card, anchored to its pin on the map: who it is, how it ranks on the latest scan, and
 * what to do next (show its grid, compare it with you, follow it for free, or buy its full profile).
 * Its name, address, website and the rest come from Google and the business: text only, and its
 * website's icon only if the app already has it.
 */

import { useEffect, useRef, useState } from "react";
import { GitCompareArrows, Grid3x3, Search, Star, StarOff, X } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { directionOf } from "@/lib/local/grid/geometry";
import type { ProfileDetails as Details } from "@/lib/local/grid/parse";
import type { LocalBusiness } from "@/lib/local/types";
import { Button, IconButton, PriceCard, Spinner, Stars, usePaid } from "../ui";
import { fmtPct, fmtRank } from "../grid/GridMetrics";
import { CrownIcon } from "../grid/rankScale";
import type { Competitor } from "./useCompetitors";
import { ProfileDetails } from "./ProfileDetails";

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-1 rounded-md bg-raise px-2 py-1" title={hint}>
      <span className="text-[11px] text-ink2">{label}</span>
      <b className="text-[13px] leading-5 font-semibold tabular-nums">{value}</b>
    </div>
  );
}

export function CompetitorCard({
  business,
  c,
  docked = false,
  keyword,
  hasScan,
  showingGrid,
  onShowGrid,
  onCompare,
  onFollow,
  following,
  checkedAt,
  onBought,
  onClose,
}: {
  business: LocalBusiness;
  c: Competitor;
  /** Under the map rather than on it: no border or shadow, and the page scrolls it. */
  docked?: boolean;
  keyword: string | null;
  hasScan: boolean;
  showingGrid: boolean;
  onShowGrid: () => void;
  onCompare: () => void;
  onFollow: () => void;
  following: "saving" | null;
  checkedAt: string | null;
  onBought: (cid: string, at: string) => void;
  onClose: () => void;
}) {
  const p = c.place;
  const [details, setDetails] = useState<{ details: Details; at: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const detailsBox = useRef<HTMLDivElement>(null);
  const [bought, setBought] = useState(false);
  const paid = usePaid((reply) => {
    if (reply.details) {
      const at = typeof reply.at === "string" ? reply.at : new Date().toISOString();
      setDetails({ details: reply.details as Details, at });
      setBought(true);
      onBought(p.cid, at);
    }
  });
  // What was just bought is brought into view inside the card.
  useEffect(() => {
    if (bought && details) detailsBox.current?.scrollIntoView({ block: "nearest" });
  }, [bought, details]);

  useEffect(() => {
    setDetails(null);
    if (!checkedAt) return;
    let live = true;
    setLoading(true);
    fetch(`/api/local/info?business=${encodeURIComponent(business.id)}&cid=${encodeURIComponent(p.cid)}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ details?: Details | null; at?: string | null }>)
      .then((j) => {
        if (live && j.details) setDetails({ details: j.details, at: j.at ?? null });
      })
      .catch(() => undefined)
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [business.id, p.cid, checkedAt]);

  const here = business.lat !== null && business.lng !== null ? { lat: business.lat, lng: business.lng } : null;
  const dir = here && p.lat !== null && p.lng !== null ? directionOf(here, { lat: p.lat, lng: p.lng }) : "";
  const km = c.km === null ? null : c.km < 1 ? `${Math.round(c.km * 1000)} m` : `${c.km.toFixed(1)} km`;
  const s = c.stat;
  const shown = details?.details.place ?? p;

  return (
    <article
      aria-label={`${p.name}, competitor`}
      className={`flex min-h-0 flex-col bg-panel text-xs text-ink ${docked ? "" : "max-h-full overflow-hidden rounded-lg border border-line2 shadow-(--shadow)"}`}
    >
      <header className="flex items-start gap-2 border-b border-line px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] leading-5 font-semibold [overflow-wrap:anywhere]">{p.name}</h3>
          <p className="text-ink2 [overflow-wrap:anywhere]">{shown.categories.length ? shown.categories.slice(0, 3).join(", ") : (shown.category ?? "No category")}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Stars rating={shown.rating} reviews={shown.reviews} />
            {km && <span className="text-ink2 tabular-nums">{km} {dir} of you</span>}
          </p>
        </div>
        <IconButton label="Close the card" onClick={onClose} className="-mr-1.5">
          <X aria-hidden />
        </IconButton>
      </header>
      <div className={`flex min-h-0 flex-col gap-3 px-3 py-2.5 ${docked ? "" : "overflow-y-auto"}`}>
        {keyword && (
          <section aria-label={`On the latest “${keyword}” scan`} className="flex flex-col gap-1.5">
            <h4 className="text-[11px] text-ink2">On the latest “{keyword}” scan</h4>
            {s ? (
              <div className="grid grid-cols-3 gap-1.5">
                <Metric label="ARP" value={fmtRank(s.arp)} hint="Average rank where it's found" />
                <Metric label="ATRP" value={fmtRank(s.atrp)} hint="Average over every point, not found counted as 21" />
                <Metric label="SoLV" value={fmtPct(s.solv)} hint="Share of points where it's in the top 3" />
              </div>
            ) : (
              <p className="text-ink2">Not in the top 20 anywhere on that scan.</p>
            )}
            {s && (
              <p className="flex flex-wrap items-center gap-x-1 text-[11px] text-ink2 tabular-nums">
                {s.top1 > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-ink">
                    <CrownIcon /> #1 at {s.top1} point{s.top1 === 1 ? "" : "s"};
                  </span>
                )}
                in the top 3 at {s.top3} of {s.points}; found at {s.found}.
              </p>
            )}
          </section>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={onShowGrid} disabled={!hasScan} aria-pressed={showingGrid} title={hasScan ? "Show this business's rank at every point of the latest scan" : "Scan a keyword on the Map grid first"}>
            <Grid3x3 aria-hidden /> {showingGrid ? "Hide their grid" : "Show their grid"}
          </Button>
          <Button size="sm" onClick={onCompare} disabled={!hasScan} title={hasScan ? "Your grid and theirs side by side" : "Scan a keyword on the Map grid first"}>
            <GitCompareArrows aria-hidden /> Compare with you
          </Button>
          <Button size="sm" onClick={onFollow} disabled={following === "saving"} aria-pressed={c.watched} title={c.watched ? "Stop following it (free)" : "Keep it on your list of competitors (free)"}>
            {following === "saving" ? <Spinner className="size-3.5" /> : c.watched ? <StarOff aria-hidden /> : <Star aria-hidden />} {c.watched ? "Following" : "Follow"}
          </Button>
          {!details && (
            <Button size="sm" onClick={() => void paid.ask("/api/local/info", { business: business.id, cid: p.cid, name: p.name })} disabled={paid.busy !== null || !!paid.quote || loading}>
              {paid.busy === "quote" || loading ? <Spinner className="size-3.5" /> : <Search aria-hidden />} Profile details
            </Button>
          )}
        </div>
        <PriceCard paid={paid} what="Get the profile">
          <p className="text-ink2">Reviews per star, what reviews mention, attributes, opening hours and popular times for {p.name}.</p>
        </PriceCard>
        <dl className="flex flex-col gap-1">
          {[
            ["Address", shown.address],
            ["Phone", shown.phone],
            ["Website", shown.domain ? <span key="w" className="inline-flex min-w-0 items-center gap-1.5"><SiteIcon site={shown.domain} untrusted size={14} /><span className="truncate">{shown.domain}</span></span> : null],
            ["Now", shown.openNow],
            ["Claimed", shown.claimed === null ? null : shown.claimed ? "Yes" : "No: anyone can suggest edits"],
            ["Photos", shown.photos === null ? null : shown.photos.toLocaleString("en-US")],
          ].map(([label, value]) => (
            <div key={label as string} className="flex min-w-0 justify-between gap-2.5">
              <dt className="shrink-0 text-ink2">{label}</dt>
              <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{value ?? <span className="text-ink3">Not shown</span>}</dd>
            </div>
          ))}
        </dl>
        {details && (
          <div ref={detailsBox}>
            <ProfileDetails details={details.details} at={details.at} />
          </div>
        )}
      </div>
    </article>
  );
}
