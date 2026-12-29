"use client";

import { useState } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { useProperty } from "@/components/providers/PropertyProvider";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { BingState, BingStatus } from "@/lib/bing/types";
import { askRoute, postJson } from "@/lib/gsc/ask";
import { Button } from "./ui";

/**
 * Settings → API keys → Bing Webmaster Tools: "Test key" asks Bing for the saved key's sites
 * (POST /api/bing/test) and says what it found, for the property picked in the sidebar:
 * "2 sites found · example.com matches the property you picked". The key never comes back.
 */

const TONE: Record<BingState, StatusTone> = {
  ok: "ok",
  no_site: "mid",
  not_connected: "off",
  bad_key: "bad",
  no_permission: "bad",
  throttled: "mid",
  failed: "bad",
};

const WORD: Record<BingState, string> = {
  ok: "Key works",
  no_site: "Key works",
  not_connected: "Not saved",
  bad_key: "Key refused",
  no_permission: "No access",
  throttled: "Try later",
  failed: "Not checked",
};

/** The status in a word and a sentence, for the result line. */
export function testResult(status: BingStatus): { tone: StatusTone; word: string; text: string } {
  const text = status.state === "ok" || status.state === "no_site" ? status.summary : (status.message ?? status.summary);
  return { tone: TONE[status.state], word: WORD[status.state], text };
}

export function BingTestKey({ saved, unsaved }: { saved: boolean; unsaved: boolean }) {
  const { selected } = useProperty();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: StatusTone; word: string; text: string } | null>(null);

  const test = async () => {
    setBusy(true);
    setResult(null);
    const { data, problem } = await askRoute<BingStatus>("/api/bing/test", "The key couldn't be tested. Try again.", {
      ...postJson({ property: selected?.siteUrl ?? null }),
      valid: (json) => typeof json.state === "string" && typeof json.summary === "string",
    });
    setResult(data ? testResult(data) : { tone: "bad", word: "Not checked", text: problem.text });
    setBusy(false);
  };

  const why = unsaved ? "Save the new key first, then test it." : !saved ? "Save a key first." : undefined;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Button size="sm" onClick={() => void test()} busy={busy} disabled={!saved || unsaved} title={why}>
        Test key
      </Button>
      <p role="status" className="min-w-0 flex-1 text-xs text-ink">
        {result ? (
          <StatusMark tone={result.tone} wrap>
            <span className="font-medium">{result.word}</span>
            <span className="text-ink2">
              {" · "}
              <SiteText>{result.text}</SiteText>
            </span>
          </StatusMark>
        ) : why ? (
          <span className="text-ink2">{why}</span>
        ) : null}
      </p>
    </div>
  );
}

const LINK = "font-medium text-acc-ink underline underline-offset-2 hover:no-underline";

/** How to get a key, step by step. Bing's API takes a pasted key; there is no sign-in. */
export function BingKeyHelp() {
  return (
    <div className="text-[11px] leading-4 text-ink2">
      <p>To get a key:</p>
      <ol className="mt-1 list-decimal space-y-0.5 pl-4">
        <li>
          Sign in at{" "}
          <a href="https://www.bing.com/webmasters/" target="_blank" rel="noreferrer" className={LINK}>
            <span className="mr-1 inline-flex align-[-3px]">
              <BrandIcon name="bing" size={14} showTitle={false} />
            </span>
            bing.com/webmasters
          </a>
          .
        </li>
        <li>If your sites aren&apos;t there yet, import them from Google Search Console.</li>
        <li>Open Settings → API Access, and accept the terms.</li>
        <li>Choose API Key → Generate, then copy the key and paste it here.</li>
      </ol>
      <p className="mt-1">One key covers every site in your Bing account. RanknestAI only reads data and submits URLs you confirm.</p>
    </div>
  );
}
