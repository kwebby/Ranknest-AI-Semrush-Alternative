"use client";

/**
 * Getting reviews (paid): how many of the business's newest, which competitors (up to three), and how fast. The
 * price comes from the server and shows on the price card; nothing is sent until the user presses its button.
 * Once a business has been pulled, the usual choice is only its newest 20 or 50, merged into what's there.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import { allDepth, quoteLines, QUEUE_LABEL, type OrderTarget } from "@/lib/local/reviews/order";
import { FIRST_DEPTHS, MAX_COMPETITORS, MAX_DEPTH, NEW_DEPTHS, type Candidate, type Queue, type ReviewSet } from "@/lib/local/reviews/types";
import type { LocalBusiness } from "@/lib/local/types";
import { businessHref } from "../LocalShell";
import { Button, Card, CardHead, IconButton, LINK, PriceCard, Stars, usd, usePaid } from "../ui";
import { count } from "./parts";

type Choice = "skip" | `new:${number}` | `first:${number}` | "first:all";

const parse = (c: Choice): { mode: "first" | "new"; depth: number | "all" } | null => {
  if (c === "skip") return null;
  const [mode, depth] = c.split(":") as ["first" | "new", string];
  return { mode, depth: depth === "all" ? "all" : Number(depth) };
};

function choicesFor(pulled: boolean, reviewsCount: number | null): { value: Choice; label: string }[] {
  const all = allDepth(reviewsCount);
  const first = [
    ...FIRST_DEPTHS.filter((d) => all === null || d < all).map((d) => ({ value: `first:${d}` as Choice, label: `${pulled ? "Again: newest" : "Newest"} ${d}` })),
    ...(all !== null ? [{ value: "first:all" as Choice, label: `All ${count(all)}${reviewsCount !== null && reviewsCount > MAX_DEPTH ? " (the most at once)" : ""}` }] : []),
  ];
  const fresh = NEW_DEPTHS.map((d) => ({ value: `new:${d}` as Choice, label: `Only new: newest ${d}` }));
  return pulled ? [...fresh, ...first] : first;
}

export function PullPanel({ business, sets, candidates, onStarted, onClose }: {
  business: LocalBusiness;
  sets: ReviewSet[];
  candidates: Candidate[];
  onStarted: () => void;
  onClose?: () => void;
}) {
  const ownSet = sets.find((s) => s.own) ?? null;
  const ownCount = ownSet?.reviewsCount ?? business.reviews;
  const ownChoices = choicesFor(!!ownSet, ownCount);
  const [own, setOwn] = useState<Choice>(ownChoices[ownSet ? 0 : 1]?.value ?? ownChoices[0]?.value ?? "skip");
  const [picked, setPicked] = useState<Map<string, Choice>>(new Map());
  const [queue, setQueue] = useState<Queue>("standard");
  const paid = usePaid(() => onStarted());

  const toggle = (c: Candidate) =>
    setPicked((was) => {
      const next = new Map(was);
      if (next.has(c.cid)) next.delete(c.cid);
      else if (next.size < MAX_COMPETITORS) next.set(c.cid, c.pulled ? "new:20" : "first:50");
      return next;
    });

  // The list price before asking, worked out the same way as the server's (the price card is what counts).
  const estimate = useMemo(() => {
    const targets: OrderTarget[] = [];
    const o = parse(own);
    if (o) targets.push({ cid: business.cid, name: business.name, own: true, mode: o.mode, depth: o.depth === "all" ? (allDepth(ownCount) ?? 0) : o.depth });
    for (const [cid, choice] of picked) {
      const p = parse(choice);
      const c = candidates.find((x) => x.cid === cid);
      if (p && c) targets.push({ cid, name: c.name, own: false, mode: p.mode, depth: p.depth === "all" ? (allDepth(c.reviews) ?? 0) : p.depth });
    }
    return { targets, price: quoteLines(targets, queue).reduce((s, l) => s + l.price, 0) };
  }, [own, picked, queue, business, ownCount, candidates]);

  const ask = () => {
    const o = parse(own);
    void paid.ask("/api/local/reviews", {
      business: business.id,
      own: o,
      competitors: [...picked].map(([cid, choice]) => ({ cid, ...parse(choice) })),
      queue,
    });
  };

  const choosing = !paid.quote;
  return (
    <Card as="section" padded={false} aria-labelledby="rv-pull">
      <CardHead id="rv-pull" title="Get reviews">
        <span className="flex items-center gap-2 text-[11px] text-ink2">
          DataForSEO Google Reviews, queued: it can take a few minutes. You can leave this page.
          {onClose && (
            <IconButton label="Close" onClick={onClose} disabled={paid.busy === "run"}>
              <X className="size-3.5" aria-hidden />
            </IconButton>
          )}
        </span>
      </CardHead>
      <div className="flex flex-col gap-4 p-4">
        <fieldset disabled={!choosing} className="flex flex-col gap-2">
          <legend className="mb-1.5 text-xs font-semibold text-ink">Your reviews</legend>
          <div role="group" aria-label="How many of your reviews" className="flex flex-wrap gap-1.5">
            {[...ownChoices, { value: "skip" as Choice, label: "Not this time" }].map((c) => (
              <button key={c.value} type="button" className="rn-chip" aria-pressed={own === c.value} onClick={() => setOwn(c.value)}>
                {c.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-ink2">
            {ownSet
              ? `${count(ownSet.reviews.length)} pulled so far. “Only new” fetches the newest few and merges them by review, so keeping current is cheap.`
              : `Newest first. ${ownCount !== null ? `Google shows ${count(ownCount)} reviews.` : ""} DataForSEO returns at most ${count(MAX_DEPTH)} at once.`}
          </p>
        </fieldset>

        <fieldset disabled={!choosing} className="flex flex-col gap-2">
          <legend className="mb-1.5 text-xs font-semibold text-ink">Competitors to compare (up to {MAX_COMPETITORS})</legend>
          {candidates.length ? (
            <ul className="flex flex-col gap-1">
              {candidates.slice(0, 12).map((c) => {
                const on = picked.has(c.cid);
                const full = !on && picked.size >= MAX_COMPETITORS;
                const choices = choicesFor(c.pulled, c.reviews);
                return (
                  <li key={c.cid} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-1 py-0.5">
                    <label className={`flex min-w-0 flex-[0_1_auto] items-center gap-2 ${full ? "text-ink3" : ""}`}>
                      <input type="checkbox" checked={on} disabled={full} onChange={() => toggle(c)} className="size-3.5 accent-[var(--acc)]" />
                      <span className="min-w-0 truncate" title={c.name}>{c.name}</span>
                      <Stars rating={c.rating} reviews={c.reviews} className="shrink-0 text-[11px] text-ink2" />
                      <span className="shrink-0 text-[11px] text-ink2">
                        {c.pulled ? "· pulled before" : c.top3?.points ? `· top 3 at ${c.top3.points} of ${c.top3.of} grid points` : c.source === "grid" ? "· on the map grid" : c.source === "nearby" ? "· nearby" : c.source === "watched" ? "· watched" : ""}
                      </span>
                    </label>
                    {on && (
                      <select
                        className="rn-in rn-btn-sm h-7 w-auto"
                        aria-label={`How many of ${c.name}'s reviews`}
                        value={picked.get(c.cid)}
                        onChange={(e) => setPicked((was) => new Map(was).set(c.cid, e.target.value as Choice))}
                      >
                        {choices.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-ink2">
              No competitors found yet. Run a <Link href={businessHref(business.id, "grid")} className={LINK}>map grid scan</Link> or look on{" "}
              <Link href={businessHref(business.id, "competitors")} className={LINK}>Competitors</Link>, then come back.
            </p>
          )}
        </fieldset>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col items-start gap-1.5">
            <span className="text-xs font-semibold text-ink">Speed</span>
            <Segmented
              label="Speed"
              size="sm"
              options={[
                { value: "standard", label: "Standard", title: QUEUE_LABEL.standard },
                { value: "priority", label: "Priority", title: QUEUE_LABEL.priority },
              ]}
              value={queue}
              onChange={(v) => choosing && setQueue(v)}
            />
            <span className="text-[11px] text-ink2">{QUEUE_LABEL[queue]}. Priority costs twice as much.</span>
          </div>
          {choosing && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[11px] text-ink2 tabular-nums">
                {estimate.targets.length ? `About ${usd(estimate.price)} at list price` : "Pick something to pull"}
              </span>
              <Button variant="primary" onClick={ask} disabled={!estimate.targets.length || paid.busy !== null}>
                {paid.busy === "quote" ? "Checking the price…" : "See the price"}
              </Button>
            </div>
          )}
        </div>
        <PriceCard paid={paid} what="Pull reviews" />
      </div>
    </Card>
  );
}
