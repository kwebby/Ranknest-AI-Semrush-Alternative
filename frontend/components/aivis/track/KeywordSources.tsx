"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardPaste, Coins, Database, LoaderCircle, Sparkles, Trash2 } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Site } from "@/components/v2/SiteIcon";
import { LABS_PRICE, labsRankedKeywordsCost, usd } from "@/lib/dataforseo/prices";
import type { VisSet } from "@/lib/geo/visibility/types";
import { Panel, btnGhost, fmt, linkCls, plural } from "./ui";
import { trackFetch, type Track } from "./useTrack";

/**
 * Where the keywords come from: Search Console (free, your own site), Labs Ranked Keywords (a
 * competitor's: counting them is paid and asks first), a pasted list, and the questions AI already
 * answers. Also the brand words, and removing a competitor (asks first).
 */

const Spinner = () => <LoaderCircle aria-hidden className="motion-safe:animate-spin" />;

export function KeywordSources({ track, set, location, language, onChanged }: { track: Track; set: VisSet | null; location: string; language: string; onChanged: () => Promise<void> }) {
  const data = track.data!;
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [countAsk, setCountAsk] = useState(false);
  const [removeAsk, setRemoveAsk] = useState(false);
  const [terms, setTerms] = useState("");
  const router = useRouter();
  const countCost = labsRankedKeywordsCost(1);
  useEffect(() => setTerms((set?.brandTerms ?? []).join(", ")), [set?.brandTerms]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action);
    setError(null);
    setNote(null);
    try {
      const json = await trackFetch<{ added?: number; total?: number; rows?: number; found?: boolean; cost?: number }>("/api/geo/ai-visibility/track/keywords", {
        method: "POST",
        body: JSON.stringify({ property: track.property || undefined, target: track.target || undefined, action, locationName: location, languageCode: language, ...extra }),
      });
      if (action === "delete_set") {
        router.push("/geo/ai-visibility/keywords");
        await onChanged();
        return;
      }
      if (action === "brand") setNote("Brand words saved: branded keywords re-tagged.");
      if (action === "gsc")
        setNote(
          `Search Console reported ${fmt(json.rows)} queries; ${fmt(json.added)} new. The set now holds ${fmt(json.total)}.${(json as { stale?: number }).stale ? ` ${fmt((json as { stale?: number }).stale)} are not in the latest window (marked).` : ""}`,
        );
      else if (action === "paste") setNote(`${fmt(json.added)} keyword${json.added === 1 ? "" : "s"} added (${fmt(json.total)} in the set).`);
      else if (action === "discover") setNote(json.found ? `${fmt(json.added)} questions added from the AI mentions database.` : "Nothing from the AI mentions database for this site yet: get it on the Mentions tab first.");
      else if (action === "labs_count") setNote(`DataForSEO Labs has ${fmt(json.total)} ranked keywords for ${data.target} (this lookup cost ${usd(json.cost ?? 0)}).`);
      if (action === "paste") setText("");
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
      setCountAsk(false);
      setRemoveAsk(false);
    }
  };

  return (
    <Panel
      title={
        <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
          Keywords for <Site site={data.target} />
        </span>
      }
      action={<span className="text-xs text-ink2">{set ? `${fmt(set.count)} saved` : "none yet"}</span>}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] items-start gap-x-5 gap-y-4 px-4 py-3 text-xs">
        {data.own ? (
          <div className="flex flex-col items-start gap-2">
            <h3 className="flex items-center gap-1.5 font-semibold text-ink">
              <BrandIcon name="google" size={16} showTitle={false} /> Search Console
            </h3>
            <p className="text-[11px] leading-4 text-ink2">
              Every query Search Console reports for the last three months (free). Rare queries Google hides for privacy never appear.
              {set?.gscRange ? ` Loaded ${set.gscRange.startDate} → ${set.gscRange.endDate}.` : ""}
            </p>
            <button type="button" className={btnGhost} disabled={!!busy || !data.gsc || !data.property} onClick={() => void act("gsc")}>
              {busy === "gsc" ? <Spinner /> : <Database aria-hidden />}
              {set?.bySource.gsc ? "Refresh from Search Console" : "Load every query (free)"}
            </button>
            {!data.gsc && (
              <p className="text-[11px] leading-4 text-ink">
                Search Console is not connected.{" "}
                <Link href="/properties" className={linkCls}>
                  Connect it in Properties
                </Link>
                , or open a competitor to use ranked keywords instead.
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <h3 className="font-semibold text-ink">Ranked keywords (DataForSEO Labs)</h3>
            <p className="text-[11px] leading-4 text-ink2">
              The keywords <Site site={data.target} size={14} className="align-bottom" /> ranks for, by search volume. First see how many there are ({usd(countCost)}); fetching them is priced into each option ({usd(LABS_PRICE.perTask)} per 1,000 + {usd(LABS_PRICE.perItem)} per keyword).
              {set?.labsTotal != null ? ` Labs has ${fmt(set.labsTotal)}.` : ""}
            </p>
            <button type="button" className={btnGhost} disabled={!!busy || !data.dfs} onClick={() => setCountAsk(true)}>
              {busy === "labs_count" ? <Spinner /> : <Coins aria-hidden />} Count its keywords · {usd(countCost)}
            </button>
          </div>
        )}

        <div className="flex flex-col items-start gap-2">
          <label htmlFor="aivis-paste" className="font-semibold text-ink">
            Paste keywords
          </label>
          <textarea id="aivis-paste" value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="one keyword per line" className="rn-in" />
          <button type="button" className={btnGhost} disabled={!!busy || !text.trim()} onClick={() => void act("paste", { text })}>
            {busy === "paste" ? <Spinner /> : <ClipboardPaste aria-hidden />} Add to the set
          </button>
        </div>

        <div className="flex flex-col items-start gap-2">
          <h3 className="font-semibold text-ink">Questions AI already answers</h3>
          <p className="text-[11px] leading-4 text-ink2">The prompts the AI mentions database has for this site: its saved report and every row you fetched (free).</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button type="button" className={btnGhost} disabled={!!busy} onClick={() => void act("discover")}>
              {busy === "discover" ? <Spinner /> : <Sparkles aria-hidden />} Add them
            </button>
            <Link href={track.href("/geo/ai-visibility/mentions")} className={linkCls}>
              Find more in Mentions
            </Link>
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line px-4 py-3 text-xs">
        <div className="flex flex-wrap items-end gap-2">
          <form
            className="flex min-w-0 flex-[1_1_320px] items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void act("brand", { terms: terms.split(/[,\n]/).map((t) => t.trim()).filter(Boolean) });
            }}
          >
            <label className="rn-label min-w-0 flex-1">
              Brand words
              <input value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="Separate them with commas" aria-describedby="aivis-brand-words" className="rn-in" />
            </label>
            <button type="submit" className={btnGhost} disabled={!!busy || !set}>
              {busy === "brand" && <Spinner />} Save brand words
            </button>
          </form>
          {!data.own && set && (
            <button type="button" className={`${btnGhost} max-w-full`} disabled={!!busy} onClick={() => setRemoveAsk(true)}>
              <Trash2 aria-hidden /> Remove <Site site={data.target} size={14} />
            </button>
          )}
        </div>
        <p id="aivis-brand-words" className="text-[11px] leading-4 text-ink2">
          Keywords with these words (whole words), the brand ({set?.brand || brandOf(data.target)}) or the domain are tagged branded. An everyday-word brand (“square”, “notion”) counts only with the domain unless you add it here.
        </p>
      </div>
      {(note || error) && (
        <p className={`border-t border-line px-4 py-2 text-xs ${error ? "text-danger" : "text-ink"}`} role={error ? "alert" : "status"}>
          {error ?? note}
        </p>
      )}
      {removeAsk && set && (
        <ConfirmDialog
          title={`Remove ${data.target}?`}
          detail={`Its ${plural(set.count, "keyword")} and every check of them go. This can't be undone; counting and checking them again costs DataForSEO credits again.`}
          confirmLabel="Remove"
          busy={busy === "delete_set"}
          onConfirm={() => void act("delete_set")}
          onCancel={() => setRemoveAsk(false)}
        />
      )}
      {countAsk && (
        <ConfirmDialog
          title={`Count ${data.target}'s ranked keywords · ${usd(countCost)}`}
          detail={`One DataForSEO Labs call (${usd(LABS_PRICE.perTask)} + one keyword at ${usd(LABS_PRICE.perItem)}) tells how many keywords ${data.target} ranks for in ${location}, so “All keywords” can be priced. Nothing else is fetched.`}
          confirmLabel={`Count · ${usd(countCost)}`}
          tone="primary"
          busy={busy === "labs_count"}
          onConfirm={() => void act("labs_count", { approvedCost: countCost })}
          onCancel={() => setCountAsk(false)}
        />
      )}
    </Panel>
  );
}

/** "harbor lane" for harbor-lane.example: the brand guess the server makes too (aivis-demo brandFromDomain). */
const brandOf = (target: string) => (target.replace(/^www\./, "").split(".")[0] ?? target).replace(/[-_]+/g, " ");
