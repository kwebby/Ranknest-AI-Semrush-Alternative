"use client";

import Link from "next/link";
import { KeyRound, Loader2, RefreshCw } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import type { BingMatchReason, BingSiteInfo, BingState } from "@/lib/bing/types";

/**
 * What the page says instead of Bing's numbers, for each state the data layer answers: never a blank
 * or an error page. Each says what happened in a sentence, and the steps that fix it. The same words
 * show on the Bing page (whole) and inline on Performance's Bing and Both views (`inline`).
 */

export type BingProblemState = Exclude<BingState, "ok">;

export interface StateWords {
  title: string;
  tone: "mid" | "bad" | "off";
  /** A sentence: what happened. */
  text: string;
  steps: string[];
  /** Where to fix it in the app, when it's here. */
  link?: { href: string; label: string };
  /** Asking again could help now. */
  retry: boolean;
}

/** The words for a state. `host` is the property's name ("blog.example.com"); `message` the route's own. */
export function stateWords(state: BingProblemState, host: string, opts: { reason?: BingMatchReason | null; message?: string | null } = {}): StateWords {
  switch (state) {
    case "not_connected":
      return {
        title: "Connect Bing in Settings → API keys",
        tone: "off",
        text: "Bing Webmaster Tools isn't connected yet, so there are no Bing numbers to show.",
        steps: [
          "In Bing Webmaster Tools, open Settings → API Access and generate an API key.",
          "In RanknestAI, open Settings → API keys and paste it under Bing Webmaster Tools.",
          "Come back here: Bing's numbers take about 10 seconds the first time.",
        ],
        link: { href: "/settings/keys", label: "Open Settings → API keys" },
        retry: false,
      };
    case "no_site":
      if (opts.reason === "not_verified") {
        return {
          title: `${host} isn't verified in Bing yet`,
          tone: "mid",
          text: `${host} is in your Bing Webmaster Tools account, but Bing shares a site's data only once it's verified.`,
          steps: [`In Bing Webmaster Tools, open ${host} and finish its verification.`, "Come back and press Refresh."],
          retry: true,
        };
      }
      if (opts.reason === "not_a_website") {
        return { title: "Bing has nothing for this property", tone: "off", text: opts.message || `${host} isn't a website, so Bing has nothing for it.`, steps: ["Pick a website property in the sidebar."], retry: false };
      }
      return {
        title: `${host} isn't in your Bing account`,
        tone: "mid",
        text: `Your Bing key works, but ${host} isn't one of the sites in your Bing Webmaster Tools account.`,
        steps: [
          `In Bing Webmaster Tools, add ${host}. "Import from Google Search Console" adds all your sites at once and verifies them.`,
          "Wait until Bing shows it as verified.",
          "Come back and press Refresh.",
        ],
        retry: true,
      };
    case "bad_key":
      return {
        title: "Bing didn't accept the API key",
        tone: "bad",
        text: "The key saved in Settings was refused by Bing.",
        steps: ["In Bing Webmaster Tools, open Settings → API Access and copy the key again, or generate a new one.", "Paste it in Settings → API keys and press Test."],
        link: { href: "/settings/keys", label: "Open Settings → API keys" },
        retry: false,
      };
    case "no_permission":
      return {
        title: "Bing won't share this site's data with this key",
        tone: "bad",
        text: `Bing says this key can't read ${host}.`,
        steps: [`Check that ${host} is verified in Bing Webmaster Tools under the same account as the key.`, "Then press Refresh."],
        link: { href: "/settings/keys", label: "Open Settings → API keys" },
        retry: true,
      };
    case "throttled":
      return {
        title: "Bing asked us to slow down",
        tone: "mid",
        text: "Bing is limiting requests from this key. Try again in an hour.",
        steps: ["Leave it for an hour; the numbers already saved stay on the page."],
        retry: false,
      };
    case "failed":
    default:
      return {
        title: "Couldn't reach Bing",
        tone: "bad",
        text: "Bing couldn't be reached, or didn't answer as expected.",
        steps: ["Try again in a minute."],
        retry: true,
      };
  }
}

const TONE_WORD: Record<StateWords["tone"], string> = { off: "Not connected", mid: "Needs a step", bad: "Problem" };

export function BingStatePanel({
  state,
  host,
  reason,
  message,
  sites,
  onRetry,
  busy = false,
  inline = false,
}: {
  state: BingProblemState;
  host: string;
  reason?: BingMatchReason | null;
  message?: string | null;
  /** The Bing account's sites, when the state is no_site. */
  sites?: BingSiteInfo[];
  onRetry?: () => void;
  busy?: boolean;
  /** Smaller, inside another page (Performance's Bing and Both). */
  inline?: boolean;
}) {
  const w = stateWords(state, host, { reason, message });
  return (
    <section
      role={inline ? "status" : undefined}
      aria-label={w.title}
      data-bing-state={state}
      className={`rounded-lg border border-line bg-panel text-xs ${inline ? "px-4 py-3" : "mx-auto w-full max-w-[640px] px-5 py-4"}`}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-0.5 inline-flex shrink-0">
          <BrandIcon name="bing" size={inline ? 20 : 28} showTitle={false} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-[13px] font-semibold text-ink">
              <SiteText>{w.title}</SiteText>
            </h2>
            <StatusMark tone={w.tone}>{TONE_WORD[w.tone]}</StatusMark>
          </div>
          <p className="mt-1 text-ink2">
            <SiteText>{w.text}</SiteText>
          </p>
          <ol className="mt-2 flex list-decimal flex-col gap-1 pl-4 text-ink">
            {w.steps.map((s) => (
              <li key={s}>
                <SiteText>{s}</SiteText>
              </li>
            ))}
          </ol>
          {state === "no_site" && sites && sites.length > 0 && (
            <div className="mt-2.5">
              <p className="text-[11px] text-ink2">Sites in your Bing account:</p>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {sites.map((s) => (
                  <li key={s.url} className="rn-tag inline-flex items-center gap-1.5">
                    <Site site={s.url}>{s.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</Site>
                    {!s.verified && <span className="text-ink3">(not verified)</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(w.link || (w.retry && onRetry)) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {w.link && (
                <Link href={w.link.href} className={`rn-btn ${inline ? "rn-btn-sm" : ""} ${state === "not_connected" ? "rn-btn-pri" : ""}`}>
                  <KeyRound aria-hidden /> {w.link.label}
                </Link>
              )}
              {w.retry && onRetry && (
                <button type="button" onClick={onRetry} disabled={busy} className={`rn-btn ${inline ? "rn-btn-sm" : ""}`}>
                  <RefreshCw aria-hidden className={busy ? "animate-spin motion-reduce:animate-none" : undefined} /> {state === "failed" ? "Try again" : "Refresh"}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** While Bing's numbers load. The first time, the app fetches them from Bing, which takes a while. */
export function BingLoading({ label = "Fetching from Bing, about 10 seconds" }: { label?: string }) {
  const block = "animate-pulse rounded-lg bg-raise motion-reduce:animate-none";
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3">
      <p className="flex items-center gap-2 text-xs text-ink2">
        <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        {label}
      </p>
      <div className={`h-16 ${block}`} />
      <div className="flex flex-wrap gap-3">
        <div className={`h-56 flex-[1_1_320px] ${block}`} />
        <div className={`h-56 flex-[1_1_320px] ${block}`} />
      </div>
      <div className={`h-48 ${block}`} />
    </div>
  );
}
