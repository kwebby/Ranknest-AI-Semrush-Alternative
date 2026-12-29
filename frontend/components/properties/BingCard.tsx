"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { KeyRound, RefreshCw } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { BingState, BingStatus } from "@/lib/bing/types";
import { askRoute, type Problem } from "@/lib/gsc/ask";

/**
 * Properties → the Bing Webmaster Tools card, beside Google's: whether a Bing key is saved, whether
 * Bing accepts it, and which Bing site matches the property picked in the sidebar. Bing connects with
 * a pasted API key (no sign-in), so the card's action leads to Settings → API keys.
 */

const STATE_WORD: Record<BingState, { tone: StatusTone; word: string }> = {
  ok: { tone: "ok", word: "Connected" },
  no_site: { tone: "mid", word: "No matching site" },
  not_connected: { tone: "off", word: "Not connected" },
  bad_key: { tone: "bad", word: "Key refused" },
  no_permission: { tone: "bad", word: "No access" },
  throttled: { tone: "mid", word: "Busy" },
  failed: { tone: "bad", word: "Couldn't check" },
};

/** The card's heading and sentence for a status. */
export function bingCardText(status: BingStatus): { title: string; text: string } {
  if (status.state === "not_connected") return { title: "Connect Bing Webmaster Tools", text: "Add your Bing API key to read Bing clicks, impressions, queries, crawl and AI citations for your sites." };
  if (status.state === "ok") return { title: "Connected to Bing Webmaster Tools", text: status.summary };
  if (status.state === "no_site") return { title: "Bing Webmaster Tools", text: `${status.summary}. ${status.message ?? ""}`.trim() };
  return { title: "Bing Webmaster Tools", text: status.message ?? status.summary };
}

export function BingCard({ property }: { property: string | null }) {
  const [status, setStatus] = useState<BingStatus | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    const query = property ? `?${new URLSearchParams({ property })}` : "";
    const { data, problem: p } = await askRoute<BingStatus>(`/api/bing/status${query}`, "The Bing connection couldn't be checked.", {
      cache: "no-store",
      valid: (json) => typeof json.state === "string",
    });
    setStatus(data ?? null);
    setProblem(p ?? null);
  }, [property]);

  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) void load();
    });
    return () => {
      alive = false;
    };
  }, [load]);

  // Connected and not connected say so in the heading, as Google's card does; a problem gets a mark too.
  const mark = status && status.state !== "ok" && status.state !== "not_connected" ? STATE_WORD[status.state] : null;
  const words = status ? bingCardText(status) : null;
  return (
    <section aria-label="Bing connection" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-panel px-4 py-3.5">
      <BrandIcon name="bing" size={24} />
      <div className="min-w-[min(300px,100%)] flex-1">
        <h2 className="text-[13px] leading-5 font-semibold text-ink">{words?.title ?? "Bing Webmaster Tools"}</h2>
        <p className="text-xs text-ink2">
          {mark && (
            <>
              <StatusMark tone={mark.tone} className="font-medium text-ink">
                {mark.word}
              </StatusMark>
              {" · "}
            </>
          )}
          {words ? <SiteText>{words.text}</SiteText> : (problem?.text ?? "Checking the connection…")}
        </p>
      </div>
      {problem && !status ? (
        <button type="button" onClick={() => void load()} className="rn-btn">
          <RefreshCw aria-hidden /> Try again
        </button>
      ) : (
        <Link href="/settings/keys#keys-bing" className={`rn-btn ${status?.state === "not_connected" ? "rn-btn-pri" : ""}`}>
          <KeyRound aria-hidden /> {status?.state === "not_connected" ? "Add API key in Settings" : "Bing key settings"}
        </Link>
      )}
    </section>
  );
}
