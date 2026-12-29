"use client";

import { useId, useMemo, useState } from "react";
import { CircleAlert, Send } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusMark } from "@/components/v2/StatusMark";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { BingQuota, BingSubmitResult } from "@/lib/bing/types";
import { MAX_SUBMIT_URLS } from "@/lib/bing/types";
import { pagePath } from "../home";
import { Panel } from "./parts";
import { chosenUrls, plural, readUrlList, submitBlock, submitConfirmText, whole, type Suggestion } from "./bing";

/**
 * Submit to Bing: ask Bing to crawl some of the site's pages (POST /api/bing/submit, SubmitUrlBatch).
 * The page suggests pages Google shows but Bing's top pages don't include, and takes pasted URLs. It
 * always asks first, naming how many URLs and what's left of today's quota after them; nothing is sent
 * without that yes. Then it says what Bing took, or why it refused.
 */

export type SubmitOutcome =
  | { ok: true; result: BingSubmitResult }
  | { ok: false; message: string; invalid?: string[]; quota?: BingQuota | null };

/** Sends a batch. Only ever called from the confirmation's yes. */
export async function postSubmit(property: string, urls: string[]): Promise<SubmitOutcome> {
  try {
    const res = await fetch("/api/bing/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ property, urls }) });
    const json = (await res.json().catch(() => null)) as (BingSubmitResult & { error?: string; message?: string; invalid?: string[]; quota?: BingQuota }) | null;
    if (res.ok && json?.ok) return { ok: true, result: json };
    return { ok: false, message: json?.message || "Bing didn't take the batch. Nothing was sent.", invalid: json?.invalid, quota: json?.quota ?? null };
  } catch {
    return { ok: false, message: "The app didn't answer, so nothing was sent. Check that it's still running, then try again." };
  }
}

/**
 * The flow: `ask` opens the confirmation for these URLs, `cancel` closes it, and only `confirm` sends.
 * `send` is called once per yes, never before.
 */
export function useSubmitFlow(send: (urls: string[]) => Promise<SubmitOutcome>, onSent?: (outcome: SubmitOutcome) => void) {
  const [phase, setPhase] = useState<"idle" | "asking" | "sending">("idle");
  const [asked, setAsked] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<SubmitOutcome | null>(null);
  return {
    phase,
    asked,
    outcome,
    ask: (urls: string[]) => {
      if (!urls.length || phase === "sending") return;
      setAsked(urls);
      setOutcome(null);
      setPhase("asking");
    },
    cancel: () => {
      if (phase === "sending") return;
      setPhase("idle");
    },
    confirm: async () => {
      if (phase !== "asking" || !asked.length) return;
      setPhase("sending");
      const result = await send(asked);
      setOutcome(result);
      setPhase("idle");
      onSent?.(result);
    },
  };
}

const BLOCK_WORDS = {
  empty: "Tick a suggestion or paste URLs to submit.",
  invalid: "",
  too_many: `Bing takes at most ${MAX_SUBMIT_URLS} URLs at a time.`,
  over_quota: "",
  no_quota: "No submissions are left today. Try again tomorrow.",
} as const;

export function SubmitToBing({
  bingSite,
  quota,
  suggestions,
  send,
  onSent,
}: {
  bingSite: string;
  quota: BingQuota | null;
  suggestions: Suggestion[];
  /** Sends a batch; the page passes postSubmit. */
  send: (urls: string[]) => Promise<SubmitOutcome>;
  onSent?: (outcome: SubmitOutcome) => void;
}) {
  const [ticked, setTicked] = useState<string[]>([]);
  const [text, setText] = useState("");
  const flow = useSubmitFlow(send, (o) => {
    if (o.ok) {
      setTicked([]);
      setText("");
    }
    onSent?.(o);
  });
  const fieldId = useId();
  const pasted = useMemo(() => readUrlList(text, bingSite), [text, bingSite]);
  const urls = chosenUrls(ticked, pasted.urls);
  const shownQuota = flow.outcome?.ok ? flow.outcome.result.quota : (flow.outcome && !flow.outcome.ok && flow.outcome.quota) || quota;
  const block = submitBlock(urls.length, pasted.invalid.length, shownQuota ?? null);
  const site = bingSite.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
  const left = shownQuota ? Math.min(shownQuota.daily, shownQuota.monthly) : null;
  const words = submitConfirmText(flow.asked.length, bingSite, shownQuota ?? null);
  const why =
    block === "invalid"
      ? `${plural(pasted.invalid.length, "URL isn't", "URLs aren't")} on ${site}: ${pasted.invalid.slice(0, 3).join(", ")}${pasted.invalid.length > 3 ? " …" : ""}`
      : block === "over_quota"
        ? `Bing lets ${site} submit ${plural(left ?? 0, "more URL")} today. Choose fewer.`
        : block === "none"
          ? null
          : BLOCK_WORDS[block];
  const toggle = (url: string) => setTicked((was) => (was.includes(url) ? was.filter((u) => u !== url) : [...was, url]));

  return (
    <Panel
      title="Submit to Bing"
      note={
        shownQuota ? (
          <span className="tabular-nums">
            {whole(shownQuota.daily)} left today · {whole(shownQuota.monthly)} this month
          </span>
        ) : (
          "Quota not read"
        )
      }
      bodyClassName="grid gap-0 min-[900px]:grid-cols-2"
    >
      <div className="min-w-0 border-line px-4 py-3 text-xs min-[900px]:border-r">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-ink">Suggested pages</h3>
          {suggestions.length > 0 && (
            <button
              type="button"
              aria-pressed={ticked.length === suggestions.length}
              onClick={() => setTicked(ticked.length === suggestions.length ? [] : suggestions.map((s) => s.url))}
              className="rn-chip"
            >
              {ticked.length === suggestions.length ? "Untick all" : "Tick all"}
            </button>
          )}
        </div>
        <p className="mt-0.5 text-[11px] text-ink2">Pages Google shows that Bing doesn&apos;t, or shows far less, and linked pages missing from Bing&apos;s top pages.</p>
        {suggestions.length ? (
          <ul className="mt-2 flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
            {suggestions.map((s) => (
              <li key={s.url}>
                <label className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 hover:bg-raise">
                  <input type="checkbox" checked={ticked.includes(s.url)} onChange={() => toggle(s.url)} className="mt-0.5 size-3.5 shrink-0 accent-[var(--acc)]" />
                  <SiteIcon site={s.url} size={14} className="mt-px" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ink" title={s.url}>
                      {pagePath(s.url)}
                    </span>
                    <span className="block text-[11px] text-ink2 tabular-nums">
                      {s.reason}
                      {s.impressions > 0 ? ` · ${whole(s.impressions)} Google impr.` : ""}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-ink2">No suggestions: Bing already shows the pages Google does, or Google&apos;s numbers aren&apos;t loaded. Paste URLs instead.</p>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-2 px-4 py-3 text-xs">
        <label htmlFor={fieldId} className="rn-label">
          Or paste URLs on {site}, one per line
        </label>
        <textarea id={fieldId} value={text} onChange={(e) => setText(e.target.value)} rows={4} spellCheck={false} className="rn-in min-h-20 resize-y font-mono text-[11px]" placeholder="One address per line" />
        <p className="text-ink2 tabular-nums" aria-live="polite">
          {urls.length ? `${plural(urls.length, "URL")} chosen` : "Nothing chosen yet"}
          {left !== null && urls.length > 0 && block === "none" ? ` · ${whole(left - urls.length)} left today after these` : ""}
        </p>
        {why && (
          <p className="flex items-start gap-1.5 text-ink2">
            <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink3" />
            <span>{why}</span>
          </p>
        )}
        <div>
          <button type="button" disabled={block !== "none" || flow.phase !== "idle"} onClick={() => flow.ask(urls)} className="rn-btn rn-btn-pri">
            <Send aria-hidden /> Submit to Bing…
          </button>
        </div>
        {flow.outcome && (
          <div role="status" className="rounded-md bg-raise px-2.5 py-2">
            {flow.outcome.ok ? (
              <>
                <StatusMark tone="ok" wrap>
                  Bing took {plural(flow.outcome.result.sent.length, "URL")}
                  {flow.outcome.result.quota ? `. ${whole(flow.outcome.result.quota.daily)} left today.` : "."}
                </StatusMark>
                <ul className="mt-1.5 flex flex-col gap-0.5 text-ink2">
                  {flow.outcome.result.sent.slice(0, 6).map((u) => (
                    <li key={u} className="flex items-center gap-1.5">
                      <SiteIcon site={u} size={12} />
                      <span className="truncate">{pagePath(u)}</span>
                    </li>
                  ))}
                  {flow.outcome.result.sent.length > 6 && <li>and {whole(flow.outcome.result.sent.length - 6)} more</li>}
                </ul>
              </>
            ) : (
              <StatusMark tone="bad" wrap>
                {flow.outcome.message}
                {flow.outcome.invalid?.length ? ` ${flow.outcome.invalid.slice(0, 3).join(", ")}` : ""}
              </StatusMark>
            )}
          </div>
        )}
      </div>
      {flow.phase !== "idle" && (
        <ConfirmDialog
          title={words.title}
          detail={words.detail}
          confirmLabel={words.confirm}
          tone="primary"
          busy={flow.phase === "sending"}
          onConfirm={() => void flow.confirm()}
          onCancel={flow.cancel}
        >
          <ul aria-label="URLs to submit" className="mt-1 flex max-h-40 flex-col gap-0.5 overflow-y-auto text-xs text-ink2">
            {flow.asked.slice(0, 12).map((u) => (
              <li key={u} className="flex items-center gap-1.5">
                <SiteIcon site={u} size={12} />
                <span className="truncate">{pagePath(u)}</span>
              </li>
            ))}
            {flow.asked.length > 12 && <li>and {whole(flow.asked.length - 12)} more</li>}
          </ul>
        </ConfirmDialog>
      )}
    </Panel>
  );
}

export type { Suggestion };
