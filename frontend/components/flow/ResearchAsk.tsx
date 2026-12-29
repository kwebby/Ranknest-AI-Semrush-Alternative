"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { Depth } from "./types";

/**
 * The canvas's ask-first card for research that spends DataForSEO: a research node, a document written
 * without wired research, the SEO panel's Analyze, the Planner's document. One card per run, every
 * time, before anything starts.
 *
 * What it says comes from GET /api/flow/research/cost — lib/flow/research researchSpend(depth), the
 * same words and prices AI chat's research cards use — so the canvas and chat never disagree about what
 * research buys. Without a DataForSEO login research runs on free web results and nothing is asked.
 *
 * `ask()` resolves to "paid" (the user agreed), "free" (free web results: no login, or the user
 * chose them), or null (cancelled: start nothing). The caller passes `paid: choice === "paid"` to
 * POST /api/flow/job, which spends only on an explicit `true` — a check that fails runs free, never paid.
 *
 * The card is portalled to <body>: the SEO panel asks from inside the full-screen editor, and a card
 * rendered in the canvas tree would sit under it.
 */

export type ResearchChoice = "paid" | "free" | null;

interface CostInfo {
  dataforseo: boolean;
  aiModel: boolean;
  depth: Depth;
  results: number;
  read: number;
  spend: { asks: string; calls: string; model: string; total: string; checked: string };
}

interface Pending {
  topic: string;
  purpose: "research" | "write";
  info: CostInfo;
  resolve: (choice: ResearchChoice) => void;
}

export function useResearchAsk() {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  useEffect(() => {
    pendingRef.current = pending;
  });
  // Leaving the page with a card open: whoever asked is told "cancelled", so nothing starts later.
  useEffect(() => () => pendingRef.current?.resolve(null), []);

  const ask = useCallback(async (opts: { topic: string; depth: Depth; purpose?: "research" | "write" }): Promise<ResearchChoice> => {
    let info: CostInfo | null = null;
    try {
      const res = await fetch(`/api/flow/research/cost?depth=${opts.depth === "quick" ? "quick" : "deep"}`, { cache: "no-store" });
      info = res.ok ? ((await res.json()) as CostInfo) : null;
    } catch {
      info = null;
    }
    // No login: free web results, nothing to ask. A check that failed: free too — never paid unasked.
    if (!info?.dataforseo) return "free";
    return new Promise<ResearchChoice>((resolve) => {
      setPending((prev) => {
        prev?.resolve(null);
        return { topic: opts.topic.trim().slice(0, 80), purpose: opts.purpose ?? "research", info: info!, resolve };
      });
    });
  }, []);

  const settle = (choice: ResearchChoice) => {
    pending?.resolve(choice);
    setPending(null);
  };

  const dialog = pending ? createPortal(
    <ConfirmDialog
      tone="primary"
      title={pending.purpose === "write" ? `Research “${pending.topic}” before writing?` : `Research “${pending.topic}”?`}
      confirmLabel={`Research · ${pending.info.spend.total}`}
      onConfirm={() => settle("paid")}
      onCancel={() => settle(null)}
      detail={
        <>
          <p>
            Gets the top {pending.info.results} Google results, reads {pending.info.read === pending.info.results ? "them" : `the top ${pending.info.read}`}, and{" "}
            {pending.info.spend.asks}: {pending.info.spend.calls}.
          </p>
          <p className="mt-2">
            From your DataForSEO balance (list prices, checked {pending.info.spend.checked}).
            {pending.info.aiModel ? ` ${pending.info.spend.model}` : ""}
            {pending.purpose === "write" ? " Writing the piece then uses your AI model, as before." : ""}
          </p>
        </>
      }
    >
      <button
        type="button"
        onClick={() => settle("free")}
        className="w-full rounded-md border border-line2 px-3 py-2 text-left text-xs leading-[18px] text-ink2 hover:border-acc hover:text-ink"
      >
        Use free web results instead — no DataForSEO credits, no AI-engine answers
      </button>
    </ConfirmDialog>,
    document.body,
  ) : null;

  return { ask, dialog };
}
