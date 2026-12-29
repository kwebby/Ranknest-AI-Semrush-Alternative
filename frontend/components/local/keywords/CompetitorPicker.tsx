"use client";

/**
 * Who to compare with: the best on this business's map scans, the competitors it watches, and any site
 * the user types. Up to five. The paid check starts here, through the price card.
 */

import { useState } from "react";
import Link from "next/link";
import { Check, Grid3x3, Plus, Search } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { hostOf } from "@/lib/local/place";
import type { CompetitorOption } from "@/lib/local/gaps/known";
import { GAP_MAX_COMPETITORS } from "@/lib/local/gaps/types";
import { businessHref } from "../LocalShell";
import { Button, Card, CardHead, FOCUS, LINK, PriceCard, Spinner, type usePaid } from "../ui";

const FROM: Record<CompetitorOption["from"], string> = { map: "On your map scans", watched: "Watched", typed: "Typed in" };

/** How it does on the map, short: "Top 3 at 26% of points · average rank 9.8", or where it came from. */
function standing(o: CompetitorOption): string {
  if (o.top3 === null) return FROM[o.from];
  return `${o.from === "watched" ? "Watched · " : ""}Top 3 at ${Math.round(o.top3 * 100)}% of points · average rank ${o.atrp === null ? "—" : o.atrp.toFixed(1)}`;
}

/** The first ones shown: the best on the map. The rest wait behind "Show all". */
const FIRST = 9;

export function CompetitorPicker({
  businessId,
  options,
  chosen,
  onChosen,
  onTyped,
  location,
  scans,
  paid,
  onAsk,
  disabled,
  onClose,
}: {
  businessId: string;
  options: CompetitorOption[];
  chosen: string[];
  onChosen: (next: string[]) => void;
  onTyped: (domain: string) => void;
  location: string;
  scans: number;
  paid: ReturnType<typeof usePaid>;
  onAsk: () => void;
  disabled: boolean;
  /** Back to the check on screen without buying a new one (there's one to go back to). */
  onClose?: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [all, setAll] = useState(false);
  // The chosen ones always show, even past the first few.
  const shown = all ? options : options.filter((o, i) => i < FIRST || chosen.includes(o.domain));
  const [typedProblem, setTypedProblem] = useState<string | null>(null);
  const full = chosen.length >= GAP_MAX_COMPETITORS;

  const toggle = (domain: string) => onChosen(chosen.includes(domain) ? chosen.filter((d) => d !== domain) : full ? chosen : [...chosen, domain]);

  const add = () => {
    const d = hostOf(typed.trim());
    if (!d || !d.includes(".")) {
      setTypedProblem("Type a website, like competitor.com.");
      return;
    }
    setTypedProblem(null);
    setTyped("");
    onTyped(d);
  };

  return (
    <Card as="section" padded={false} aria-labelledby="pick-head">
      <CardHead id="pick-head" title="Compare with">
        <span className="text-[11px] text-ink2 tabular-nums">
          {chosen.length} of {GAP_MAX_COMPETITORS} chosen · keyword data for {location} (DataForSEO Labs is per country)
        </span>
      </CardHead>
      <div className="flex flex-col gap-3 p-4">
        {options.length ? (
          <>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-2" aria-label="Competitors">
            {shown.map((o) => {
              const on = chosen.includes(o.domain);
              return (
                <li key={o.domain}>
                  <button
                    type="button"
                    aria-pressed={on}
                    disabled={!on && full}
                    onClick={() => toggle(o.domain)}
                    className={`flex w-full min-w-0 items-start gap-2.5 rounded-md border px-3 py-2 text-left disabled:opacity-50 ${on ? "border-acc bg-tint" : "border-line bg-panel hover:bg-sunk"} ${FOCUS}`}
                  >
                    <span aria-hidden className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border ${on ? "border-acc bg-acc text-on-acc" : "border-line2 bg-panel"}`}>
                      {on && <Check className="size-3" />}
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex min-w-0 items-center gap-1.5 font-medium text-ink">
                        <SiteIcon site={o.domain} untrusted />
                        <span className="truncate">{o.name ?? o.domain}</span>
                        {o.name && <span className="truncate font-normal text-[11px] text-ink2">{o.domain}</span>}
                      </span>
                      <span className="text-[11px] text-ink2">{standing(o)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {options.length > shown.length || all ? (
            <div>
              <Button size="sm" variant="quiet" onClick={() => setAll((v) => !v)} aria-expanded={all}>
                {all ? "Show the best few" : `Show all ${options.length}`}
              </Button>
            </div>
          ) : null}
          </>
        ) : (
          <p className="leading-[18px] text-ink2">
            {scans
              ? "None of the businesses on your map scans lists a website. Type a competitor's website below."
              : "No map scan yet, so there's no one to suggest. "}
            {!scans && (
              <>
                <Link href={businessHref(businessId, "grid")} className={LINK}>
                  <Grid3x3 className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />
                  Scan a keyword on the map
                </Link>{" "}
                to see who ranks best around you, or type a competitor&apos;s website.
              </>
            )}
          </p>
        )}
        <form
          className="flex flex-wrap items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label className="rn-label min-w-[220px] flex-1">
            <span>Another competitor&apos;s website</span>
            <input className="rn-in" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Their website address" maxLength={200} aria-invalid={!!typedProblem} />
            {typedProblem && <span className="text-bad">{typedProblem}</span>}
          </label>
          <Button type="submit" className="mt-[18px]" disabled={!typed.trim() || full}>
            <Plus className="size-3.5" aria-hidden /> Add
          </Button>
        </form>
        <PriceCard paid={paid} what="Find gaps" />
        {!paid.quote && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-[11px] text-ink2">You&apos;ll see the price before anything is bought.</span>
            {onClose && (
              <Button onClick={onClose} disabled={paid.busy !== null}>
                Cancel
              </Button>
            )}
            <Button variant="primary" onClick={onAsk} disabled={disabled || !chosen.length || paid.busy !== null}>
              {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <Search className="size-3.5" aria-hidden />}
              Find keyword gaps
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
