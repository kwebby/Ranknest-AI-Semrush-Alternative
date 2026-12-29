"use client";

/**
 * The Local section's small parts. The panels, buttons and states are X Master's (same design, one copy),
 * re-exported so Local pages import from one place. Added here: stars, the rank colours, and the price
 * card every paid action goes through.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Star } from "lucide-react";
import type { PriceQuote } from "@/lib/local/types";
import { Button, Notice, Spinner } from "@/components/xmaster/ui";

export {
  Busy, Button, Card, CardHead, ConfirmDialog, Dialog, Empty, FOCUS, Facts, Field, IconButton, InspectorHead, InspectorSection,
  Kpi, Kpis, LINK, Notice, SectionHead, Spinner, Switch, inputClass, timeAgo,
} from "@/components/xmaster/ui";

export const usd = (n: number): string => `$${n < 0.01 ? n.toFixed(4) : n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

/** "4.6" with a star, and the review count. The star is decoration: the words say it. */
export function Stars({ rating, reviews, className = "" }: { rating: number | null; reviews?: number | null; className?: string }) {
  if (rating === null) return <span className={`text-ink3 ${className}`}>No rating</span>;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${className}`}>
      <Star className="size-3 fill-current text-mid" aria-hidden />
      <span>{rating.toFixed(1)}</span>
      {reviews != null && <span className="text-ink2">({reviews.toLocaleString("en-US")} reviews)</span>}
    </span>
  );
}

/**
 * A rank's band: 1–3 good, 4–10 middle, 11–20 low, not found. Always shown with its number or word,
 * never by colour alone.
 */
export type RankBand = "top" | "mid" | "low" | "none";
export const bandOf = (rank: number | null): RankBand => (rank === null ? "none" : rank <= 3 ? "top" : rank <= 10 ? "mid" : "low");
export const BAND_FILL: Record<RankBand, string> = { top: "var(--ok)", mid: "var(--mid)", low: "var(--bad)", none: "var(--ref)" };
export const BAND_WORD: Record<RankBand, string> = { top: "Top 3", mid: "4–10", low: "11–20", none: "Not in top 20" };

type Ask = { url: string; body: Record<string, unknown> };
type Reply = Record<string, unknown>;

/**
 * Asks for a price, shows it, and sends the order with the approved price. `ask` gets the quote;
 * `approve` sends; the reply goes to `onDone`. A changed price shows the new one to approve.
 */
export function usePaid(onDone: (reply: Reply) => void) {
  const [quote, setQuote] = useState<PriceQuote | null>(null);
  const [asking, setAsking] = useState<Ask | null>(null);
  const [busy, setBusy] = useState<"quote" | "run" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function post(a: Ask, approved?: number): Promise<{ status: number; json: Reply }> {
    const res = await fetch(a.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(approved === undefined ? a.body : { ...a.body, approved }) });
    let json: Reply = {};
    try {
      json = (await res.json()) as Reply;
    } catch {
      /* not JSON */
    }
    return { status: res.status, json };
  }

  async function ask(url: string, body: Record<string, unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy("quote");
    setProblem(null);
    try {
      const a = { url, body };
      const { status, json } = await post(a);
      if (status >= 400 || !json.quote) setProblem(String(json.message ?? json.error ?? "Couldn't get the price."));
      else {
        setAsking(a);
        setQuote(json.quote as PriceQuote);
      }
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function approve() {
    if (!asking || !quote || inFlight.current) return;
    inFlight.current = true;
    setBusy("run");
    setProblem(null);
    try {
      const { status, json } = await post(asking, quote.price);
      if (status === 409 && json.quote) {
        setQuote(json.quote as PriceQuote);
        setProblem(String(json.message ?? "The price changed."));
      } else if (status >= 400) setProblem(String(json.message ?? json.error ?? "It didn't run."));
      else {
        setQuote(null);
        setAsking(null);
        onDone(json);
      }
    } catch (err) {
      setProblem(`${(err as Error).message}. It may have been charged; check the list before trying again.`);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  const cancel = () => {
    if (busy === "run") return;
    setQuote(null);
    setAsking(null);
    setProblem(null);
  };

  return { quote, busy, problem, ask, approve, cancel, clearProblem: () => setProblem(null) };
}

/**
 * The price card: what will be bought, the total, and Run / Cancel. Nothing is sent until Run.
 * `what` names the action on the button ("Scan for $0.098").
 */
export function PriceCard({ paid, what, children }: { paid: ReturnType<typeof usePaid>; what: string; children?: ReactNode }) {
  const { quote, busy, problem } = paid;
  const box = useRef<HTMLElement>(null);
  const shown = quote !== null;
  // When the price appears below the fold, bring it (and its buttons) into view.
  useEffect(() => {
    if (!shown) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    box.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [shown]);
  if (!quote) return problem ? <Notice tone="bad">{problem}</Notice> : null;
  return (
    <section ref={box} aria-label="Price" className="flex flex-col gap-2 rounded-lg border border-line2 bg-raise px-3.5 py-3 text-xs text-ink">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">This uses your DataForSEO credit</h3>
        <span className="text-[11px] text-ink2">List prices, checked {quote.checked}. The real cost is shown afterwards.</span>
      </div>
      <ul className="flex flex-col gap-0.5 text-ink2">
        {quote.lines.map((l) => (
          <li key={l} className="tabular-nums">{l}</li>
        ))}
      </ul>
      {children}
      {problem && <Notice tone="bad">{problem}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={paid.cancel} disabled={busy === "run"}>Cancel</Button>
        <Button variant="primary" onClick={paid.approve} disabled={busy !== null}>
          {busy === "run" ? <Spinner className="size-3.5" /> : null}
          {what} for {usd(quote.price)}
        </Button>
      </div>
    </section>
  );
}
