"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Plus, X } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import { usd } from "@/lib/dataforseo/prices";
import {
  AI_EXACT_LIMITS,
  AI_FULL_SITE_LIMITS,
  AI_MARKETS,
  AI_MAX_PROMPT_PAGES,
  AI_MAX_SECTIONS,
  AI_PROMPT_LIMITS,
  normalizeSectionPath,
  type AuditAiScopesConfig,
} from "@/lib/audit/config";
import { AI_SCOPE_HELP, AI_SCOPE_LABEL, planAiScopes, readAddOnPrice } from "@/lib/audit/mentions/plan";
import type { AiScopeId } from "@/lib/audit/types";
import { Switch } from "./Switch";
import { CEILING_NOTE, PlatformsLine, PlanLines, type AiPlanInfo } from "./AiPlanParts";

/**
 * The AI Visibility module's settings: the market, the five scopes (each with its own price beside it),
 * the "read but not cited" add-on, and the live total. The total is what the Run button asks the user
 * to approve; the server prices the same config the same way (lib/audit/mentions/plan).
 */

const n = (v: number) => v.toLocaleString("en-US");

function ScopeRow({ id, on, onChange, price, disabled, children }: { id: AiScopeId; on: boolean; onChange: (next: boolean) => void; price: number | null; disabled?: boolean; children?: ReactNode }) {
  const label = AI_SCOPE_LABEL[id];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-px">
          <span className="text-ink">{label}</span>
          <span className="text-[11px] leading-4 text-ink2">{AI_SCOPE_HELP[id]}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {on && price !== null && <span className="text-ink2 tabular-nums">{usd(price)}</span>}
          {disabled ? <span className="text-ink3">—</span> : <Switch checked={on} onChange={onChange} label={label} />}
        </span>
      </div>
      {on && !disabled && children && <div className="flex flex-col gap-2 rounded-md bg-raise px-2.5 py-2">{children}</div>}
    </div>
  );
}

function Choice<V extends number>({ label, choices, value, onChange, unit }: { label: string; choices: readonly V[]; value: V; onChange: (next: V) => void; unit?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-ink2">{label}</span>
      <Segmented label={label} size="sm" options={choices.map((c) => ({ value: String(c), label: unit ? `${n(c)} ${unit}` : n(c) }))} value={String(value)} onChange={(v) => onChange(Number(v) as V)} />
    </div>
  );
}

function Count({ label, value, min, max, onChange, help }: { label: string; value: number; min: number; max: number; onChange: (next: number) => void; help?: string }) {
  const id = useId();
  return (
    <label className="flex flex-col gap-1">
      <span className="flex items-center justify-between gap-2">
        <span className="text-ink2">{label}</span>
        <span className="text-ink tabular-nums">{n(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        aria-valuetext={n(value)}
        aria-describedby={help ? id : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-5 w-full cursor-pointer rounded-sm accent-acc focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
      />
      {help && (
        <span id={id} className="text-[11px] leading-4 text-ink2">
          {help}
        </span>
      )}
    </label>
  );
}

/** Folders: the last audit's biggest ones to tick, and any the user adds. */
function SectionPicker({ cfg, info, patch }: { cfg: AuditAiScopesConfig; info: AiPlanInfo; patch: (next: Partial<AuditAiScopesConfig>) => void }) {
  const [typed, setTyped] = useState("");
  const ticked = cfg.sectionPaths;
  const suggested = info.sections;
  const extra = ticked.filter((p) => !suggested.some((s) => s.path === p));
  const toggle = (path: string) => patch({ sectionPaths: ticked.includes(path) ? ticked.filter((p) => p !== path) : [...ticked, path].slice(0, AI_MAX_SECTIONS) });
  const add = () => {
    const path = normalizeSectionPath(typed);
    if (!path) return;
    if (!ticked.includes(path)) patch({ sectionPaths: [...ticked, path].slice(0, AI_MAX_SECTIONS) });
    setTyped("");
  };
  const full = ticked.length >= AI_MAX_SECTIONS;
  return (
    <>
      {suggested.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-ink2">Folders in your last audit · tick up to {AI_MAX_SECTIONS}</span>
          <div role="group" aria-label="Folders to check" className="flex flex-wrap gap-1">
            {suggested.map((s) => (
              <button key={s.path} type="button" aria-pressed={ticked.includes(s.path)} disabled={!ticked.includes(s.path) && full} onClick={() => toggle(s.path)} className="rn-chip rn-btn-sm px-2 font-mono">
                {s.path} <span className="font-sans text-ink2">{n(s.pages)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <span className="text-[11px] leading-4 text-ink2">No earlier audit of this site to suggest folders from. Add your own, or leave none ticked to check the biggest folders this crawl finds.</span>
      )}
      {extra.length > 0 && (
        <div role="group" aria-label="Folders you added" className="flex flex-wrap gap-1">
          {extra.map((p) => (
            <span key={p} className="rn-tag inline-flex items-center gap-1 font-mono">
              {p}
              <button type="button" onClick={() => toggle(p)} aria-label={`Remove ${p}`} title={`Remove ${p}`} className="rn-btn rn-btn-quiet rn-btn-icon size-5 min-h-0 p-0">
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-1.5">
        <input
          type="text"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
          placeholder="/guides/"
          aria-label="Add a folder"
          spellCheck={false}
          disabled={full}
          className="rn-in h-7 min-w-0 flex-1 font-mono"
        />
        <button type="button" onClick={add} disabled={!normalizeSectionPath(typed) || full} className="rn-btn rn-btn-sm">
          <Plus aria-hidden /> Add
        </button>
      </div>
      {ticked.length === 0 && (
        <Count label="Biggest folders of this crawl" value={cfg.sectionCount} min={1} max={AI_MAX_SECTIONS} onChange={(v) => patch({ sectionCount: v })} help="With none ticked, the run checks this many of the folders it crawls, biggest first." />
      )}
      {ticked.length > 0 && <span className="text-[11px] leading-4 text-ink2">{n(ticked.length)} ticked. Up to 10 go in one call.</span>}
    </>
  );
}

export function AiScopesSettings({
  scopes,
  moduleOn,
  info,
  onChange,
}: {
  scopes: AuditAiScopesConfig;
  /** `modules.aiVisibility`. Off: nothing here runs, and nothing is priced. */
  moduleOn: boolean;
  info: AiPlanInfo;
  /** Merges into `aiScopes`. */
  onChange: (next: Partial<AuditAiScopesConfig>) => void;
}) {
  const plan = useMemo(() => planAiScopes(scopes, moduleOn), [scopes, moduleOn]);
  const addOn = useMemo(() => readAddOnPrice(scopes, moduleOn), [scopes, moduleOn]);
  const priceOf = (id: AiScopeId) => plan.lines.find((l) => l.scope === id)?.price ?? null;
  const marketKey = `${scopes.locationName}|${scopes.languageCode}`;
  const noKey = info.dataforseo === false;

  return (
    <div className="flex flex-col gap-3">
      {noKey && (
        <div role="status" className="flex flex-col gap-1.5 rounded-md bg-raise px-2.5 py-2 text-[11px] leading-4 text-ink">
          <StatusMark tone="off" wrap>
            Unavailable: DataForSEO isn&apos;t set up, so these checks can&apos;t run. The rest of the audit still runs.
          </StatusMark>
          <Link href="/settings/keys" className="rn-btn rn-btn-sm self-start">
            Open API keys &amp; models
          </Link>
        </div>
      )}
      {!moduleOn && <p className="text-[11px] leading-4 text-ink2">AI Visibility is switched off under Data sources, so none of these run.</p>}

      <label className="rn-label">
        Market
        <select value={marketKey} onChange={(e) => { const [locationName, languageCode] = e.target.value.split("|"); onChange({ locationName, languageCode }); }} className="rn-in" disabled={noKey}>
          {AI_MARKETS.map((m) => (
            <option key={`${m.locationName}|${m.languageCode}`} value={`${m.locationName}|${m.languageCode}`}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-col gap-1 text-[11px] leading-4 text-ink2">
        <PlatformsLine plan={plan} />
        {!plan.market.chatGpt && <span>DataForSEO has ChatGPT for United States · English only, so this market reads Google AI Overviews alone.</span>}
      </div>

      <ScopeRow id="summary" on={scopes.summary} onChange={(v) => onChange({ summary: v })} price={priceOf("summary")} disabled={noKey} />
      <ScopeRow id="fullSite" on={scopes.fullSite} onChange={(v) => onChange({ fullSite: v })} price={priceOf("fullSite")} disabled={noKey}>
        <Choice label="Rows" choices={AI_FULL_SITE_LIMITS} value={scopes.fullSiteLimit as (typeof AI_FULL_SITE_LIMITS)[number]} onChange={(v) => onChange({ fullSiteLimit: v })} />
      </ScopeRow>
      <ScopeRow id="sections" on={scopes.sections} onChange={(v) => onChange({ sections: v })} price={priceOf("sections")} disabled={noKey}>
        <SectionPicker cfg={scopes} info={info} patch={onChange} />
      </ScopeRow>
      <ScopeRow id="exactPages" on={scopes.exactPages} onChange={(v) => onChange({ exactPages: v })} price={priceOf("exactPages")} disabled={noKey}>
        <Choice label="Most pages" choices={AI_EXACT_LIMITS} value={scopes.exactLimit as (typeof AI_EXACT_LIMITS)[number]} onChange={(v) => onChange({ exactLimit: v })} />
        <span className="text-[11px] leading-4 text-ink2">
          {info.indexed
            ? `Your last audit knew ${n(info.indexed.count)} indexed ${info.indexed.count === 1 ? "page" : "pages"} (${info.indexed.source === "gsc" ? "pages with Search Console impressions" : "indexable pages that answered 200, as no Search Console property was joined"}). `
            : ""}
          The run uses pages with Search Console impressions, or the crawl&apos;s indexable pages when no property is joined, and says which.
        </span>
      </ScopeRow>
      <ScopeRow id="pagePrompts" on={scopes.pagePrompts} onChange={(v) => onChange({ pagePrompts: v })} price={priceOf("pagePrompts")} disabled={noKey}>
        <Count label="Most-cited pages" value={scopes.pagePromptPages} min={1} max={AI_MAX_PROMPT_PAGES} onChange={(v) => onChange({ pagePromptPages: v })} help="Found by Full site or Indexed pages. A page nobody cites is skipped, and costs nothing." />
        <Choice label="Prompts per page" choices={AI_PROMPT_LIMITS} value={scopes.pagePromptLimit as (typeof AI_PROMPT_LIMITS)[number]} onChange={(v) => onChange({ pagePromptLimit: v })} />
      </ScopeRow>
      <ScopeRow id="promptList" on={scopes.promptList} onChange={(v) => onChange({ promptList: v })} price={priceOf("promptList")} disabled={noKey} />

      <div className="flex flex-col gap-1 border-t border-line pt-3">
        <div className="flex items-start justify-between gap-3">
          <span className="flex min-w-0 flex-col gap-px">
            <span className="text-ink">Also check what ChatGPT read but didn&apos;t cite</span>
            <span className="text-[11px] leading-4 text-ink2">
              {plan.market.chatGpt
                ? "ChatGPT only, United States · English. Repeats Site summary, Full site, Sections and Indexed pages for the pages ChatGPT read, so it roughly doubles their cost. Pages it read and never cited are the easiest wins."
                : "Needs ChatGPT, which DataForSEO has for United States · English only. Pick that market to use it."}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {plan.market.chatGpt && addOn > 0 && <span className="text-ink2 tabular-nums">+{usd(addOn)}</span>}
            {plan.market.chatGpt && !noKey ? <Switch checked={scopes.readNotCited} onChange={(v) => onChange({ readNotCited: v })} label="Also check what ChatGPT read but didn't cite" /> : <span className="text-ink3">—</span>}
          </span>
        </div>
      </div>

      <div role="status" aria-live="polite" className="flex flex-col gap-1.5 rounded-md border border-line px-2.5 py-2">
        {plan.on && !noKey ? (
          <>
            <PlanLines plan={plan} compact />
            <span className="text-[11px] leading-4 text-ink2">{CEILING_NOTE} Run Audit shows this before anything is spent.</span>
          </>
        ) : (
          <span className="text-ink2">{noKey ? "Nothing is priced: DataForSEO isn't set up." : "Nothing picked: AI Visibility costs nothing this run."}</span>
        )}
      </div>
    </div>
  );
}
