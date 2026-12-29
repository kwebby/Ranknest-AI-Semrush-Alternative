"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/components/actions/RowActions";
import type { BrandBrain } from "@/lib/brand/types";

/**
 * design.md tab: the generated brand document, ready to paste into another tool or
 * an agent's context.
 */
export function DesignDocTab({ brain }: { brain: BrandBrain }) {
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    if (!brain.designMd) return;
    setCopied((await copyText(brain.designMd)) ? "ok" : "fail");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 1500);
  };

  return (
    <section aria-label="design.md" className="flex h-full min-h-[300px] flex-col overflow-hidden rounded-lg border border-line bg-panel text-xs">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line py-1.5 pr-2 pl-4">
        <h2 className="font-mono font-medium text-ink">design.md</h2>
        <button type="button" onClick={() => void copy()} disabled={!brain.designMd} className="rn-btn rn-btn-sm">
          {copied === "ok" ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span role="status">{copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy"}</span>
        </button>
      </div>
      <ol
        tabIndex={0}
        aria-label="Text of design.md"
        className="min-h-0 flex-1 overflow-auto bg-sunk py-3 font-mono text-[12px] leading-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
      >
        {(brain.designMd || "—").split("\n").map((line, i) => (
          <li key={i} className="grid grid-cols-[44px_minmax(0,1fr)] gap-3 pr-4">
            <span aria-hidden className="text-right text-ink3 select-none">
              {i + 1}
            </span>
            <span className={`min-h-5 whitespace-pre-wrap [overflow-wrap:anywhere] ${/^#{1,6}\s/.test(line) ? "font-medium text-ink" : "text-ink2"}`}>{line}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
