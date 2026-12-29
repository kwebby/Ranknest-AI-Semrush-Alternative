"use client";

/**
 * What to ask, where, and how fast. Prompts start from the business's keywords, category and town (free),
 * and the user edits them: up to 20. The engines' prices are per answer; the price card has the total.
 */

import { useState } from "react";
import { Plus, RotateCcw, Send, X } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Segmented } from "@/components/v2/Segmented";
import { AI_ENGINES, ANSWER_ENGINES, ENGINE_ICON, ENGINE_LABEL, MAX_PROMPTS, PROMPT_MAX_CHARS, type AiEngine, type AiMode } from "@/lib/local/ai/types";
import { Button, Card, CardHead, FOCUS, PriceCard, Spinner, usd, type usePaid } from "../ui";

export type EnginePrices = Record<AiEngine, { standard: number; live: number; low?: number; estimate: boolean }>;

const isAnswer = (e: AiEngine) => (ANSWER_ENGINES as readonly string[]).includes(e);

export function PromptEditor({
  prompts,
  onPrompts,
  suggestions,
  engines,
  onEngines,
  mode,
  onMode,
  prices,
  paid,
  onAsk,
  disabled,
  where,
}: {
  prompts: string[];
  onPrompts: (next: string[]) => void;
  suggestions: string[];
  engines: AiEngine[];
  onEngines: (next: AiEngine[]) => void;
  mode: AiMode;
  onMode: (m: AiMode) => void;
  prices: EnginePrices | null;
  paid: ReturnType<typeof usePaid>;
  onAsk: () => void;
  disabled: boolean;
  where: string;
}) {
  const [text, setText] = useState("");
  const full = prompts.length >= MAX_PROMPTS;
  const set = (i: number, v: string) => onPrompts(prompts.map((p, j) => (j === i ? v.slice(0, PROMPT_MAX_CHARS) : p)));
  const add = () => {
    const t = text.replace(/\s+/g, " ").trim();
    if (t.length < 3 || full || prompts.some((p) => p.toLowerCase() === t.toLowerCase())) return;
    onPrompts([...prompts, t]);
    setText("");
  };
  const answers = prompts.filter((p) => p.trim().length >= 3).length;
  // Ideas made from the business that aren't in the list yet: one click adds one.
  const ideas = suggestions.filter((s) => !prompts.some((p) => p.trim().toLowerCase() === s.trim().toLowerCase())).slice(0, 8);
  const about = prices ? engines.reduce((s, e) => s + answers * (isAnswer(e) ? prices[e].live : prices[e][mode]), 0) : null;
  const estimate = engines.some(isAnswer);

  return (
    <Card as="section" padded={false} aria-labelledby="ask-head">
      <CardHead id="ask-head" title="Ask the AI engines">
        <span className="text-[11px] text-ink2 tabular-nums">
          {prompts.length} of {MAX_PROMPTS} prompts · {where}
        </span>
      </CardHead>
      <div className="flex flex-col gap-3 p-4">
        <p className="leading-[18px] text-ink2">What a customer might ask. Made from your keywords, category and town: change them, add your own, or remove the ones that don&apos;t fit.</p>
        <ol className="grid grid-cols-[repeat(auto-fill,minmax(min(440px,100%),1fr))] gap-x-4 gap-y-1.5" aria-label="Prompts">
          {prompts.map((p, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="w-5 shrink-0 text-right text-[11px] text-ink3 tabular-nums">{i + 1}</span>
              <input className="rn-in min-h-7 flex-1 py-[5px]" value={p} onChange={(e) => set(i, e.target.value)} aria-label={`Prompt ${i + 1}`} maxLength={PROMPT_MAX_CHARS} />
              <button type="button" aria-label={`Remove prompt ${i + 1}`} title="Remove" onClick={() => onPrompts(prompts.filter((_, j) => j !== i))} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ol>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input className="rn-in min-w-[220px] flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="Another question a customer might ask" aria-label="New prompt" maxLength={PROMPT_MAX_CHARS} disabled={full} />
          <Button type="submit" disabled={full || text.trim().length < 3}>
            <Plus className="size-3.5" aria-hidden /> Add
          </Button>
          <Button onClick={() => onPrompts(suggestions)} title="Replace the list with the suggestions made from this business">
            <RotateCcw className="size-3.5" aria-hidden /> Suggestions
          </Button>
        </form>
        {ideas.length > 0 && !full && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink2">Ideas:</span>
            {ideas.map((idea) => (
              <button key={idea} type="button" className="rn-chip" onClick={() => onPrompts([...prompts, idea].slice(0, MAX_PROMPTS))}>
                <Plus className="size-3" aria-hidden /> {idea}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-[11px] text-ink2">Engines</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Engines">
            {AI_ENGINES.map((e) => {
              const on = engines.includes(e);
              const p = prices?.[e];
              const price = !p ? "" : p.estimate ? `${usd(p.low ?? p.live)}–${usd(p.live)} each, Live` : `${usd(p[mode])} each`;
              return (
                <button key={e} type="button" className={`rn-chip h-auto py-1 ${FOCUS}`} aria-pressed={on} onClick={() => onEngines(on ? engines.filter((x) => x !== e) : AI_ENGINES.filter((x) => x === e || engines.includes(x)))}>
                  <BrandIcon name={ENGINE_ICON[e]} size={16} showTitle={false} />
                  <span className="flex flex-col items-start leading-4">
                    <span>{ENGINE_LABEL[e]}</span>
                    {price && <span className="text-[11px] text-ink2 tabular-nums">{price}</span>}
                  </span>
                </button>
              );
            })}
          </div>
          {estimate && <p className="text-[11px] leading-4 text-ink2">Perplexity and Claude are billed at the model&apos;s own price, which DataForSEO doesn&apos;t list: the card shows the most it can cost. They always answer Live.</p>}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            label="Speed"
            size="sm"
            options={[
              { value: "standard", label: "Standard", title: "Queued at DataForSEO: answers within 45 minutes, the lowest price" },
              { value: "live", label: "Live", title: "Answers in seconds to a couple of minutes, about 3× the price" },
            ]}
            value={mode}
            onChange={(v) => onMode(v as AiMode)}
          />
          {!paid.quote && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-ink2 tabular-nums">
                {answers} prompt{answers === 1 ? "" : "s"} × {engines.length} engine{engines.length === 1 ? "" : "s"}
                {about !== null && answers && engines.length ? ` · ${estimate ? "up to " : "about "}${usd(about)}` : ""}
              </span>
              <Button variant="primary" onClick={onAsk} disabled={disabled || !answers || !engines.length || paid.busy !== null}>
                {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <Send className="size-3.5" aria-hidden />} Ask the engines
              </Button>
            </div>
          )}
        </div>
        <PriceCard paid={paid} what="Ask" />
      </div>
    </Card>
  );
}
