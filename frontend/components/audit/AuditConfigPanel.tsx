"use client";

import { useCallback, useId, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ChevronDown } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  ALL_CATEGORY_KEYS,
  AUDIT_PRESETS,
  CATEGORY_HELP,
  DEFAULT_AUDIT_CONFIG,
  GEO_CATEGORY_KEYS,
  normalizeAiScopes,
  SEO_CATEGORY_KEYS,
  type AuditConfig,
} from "@/lib/audit/config";
import { readLocalConfig, writeLocalConfig } from "@/lib/audit/settings-sync";
import { planAiScopes } from "@/lib/audit/mentions/plan";
import { OUR_BOT } from "@/lib/http/agent";
import { LIGHTHOUSE_PRICE, usd } from "@/lib/dataforseo/prices";
import type { IssueCategory } from "@/lib/audit/types";
import { CustomJsEditor } from "@/components/audit/CustomJsEditor";
import { Switch } from "@/components/audit/Switch";
import { AiScopesSettings } from "@/components/audit/AiScopesSettings";
import type { AiPlanInfo } from "@/components/audit/AiPlanParts";

/**
 * The audit's control surface: which checks run, which data sources are joined, and how
 * the crawler behaves.
 *
 * Config is saved per domain on the server (lib/audit/settings), so AI chat's audits of a site
 * run with the same switches as the page's, and each property keeps its own profile (a staging
 * site wants different switches than production). localStorage keeps the page's copy, so the
 * panel opens instantly and still works while the database is down (lib/audit/settings-sync).
 * AuditView loads and saves it, not this panel: it holds the domain and its config in one piece
 * of state, so a profile is only ever saved under the domain it was loaded for.
 *
 * It's drawn in the page's side panel, so it has no border or width of its own.
 */

/** Where the panel's settings stand against the server's copy (AuditView keeps it). */
export type AuditSettingsSync = "saving" | "saved" | "local";

/** Human labels for the 16 rule categories. Mirrors CATEGORY_LABEL in report.ts. */
const CATEGORY_LABEL: Record<IssueCategory, string> = {
  indexability: "Indexability",
  crawlability: "Crawlability & 404s",
  onpage: "On-Page",
  content: "Content",
  links: "Internal Linking",
  performance: "Speed & Performance",
  https: "HTTPS & Security",
  markup: "Markup",
  international: "International",
  "geo-access": "AI Crawl Access",
  "geo-llms": "llms.txt",
  "geo-schema": "Structured Data",
  "geo-extract": "Extractability",
  "geo-answer": "Answerability",
  "geo-eeat": "E-E-A-T",
  "geo-entity": "Entity Clarity",
};

/**
 * The data sources an audit run joins. The AI analysis is not one of them: it is written on demand
 * from the report's "AI Analysis" tab ("Analyze with AI"), never during the crawl, so its old switch
 * here changed nothing and is gone. `modules.aiAnalysis` stays in AuditConfig only so saved profiles
 * keep loading.
 */
const MODULE_LABEL: Record<Exclude<keyof AuditConfig["modules"], "aiAnalysis">, { label: string; help: string }> = {
  gsc: {
    label: "Search Console join",
    help: "Adds coverage buckets and real clicks/impressions per URL. Needs a connected property.",
  },
  cwv: {
    label: "Core Web Vitals",
    help: `Lighthouse LCP/CLS/TBT on up to 8 pages via DataForSEO, up to ${usd(8 * LIGHTHOUSE_PRICE)} an audit. The slowest stage of an audit.`,
  },
  aiVisibility: {
    label: "AI Visibility",
    help: "Which Google AI Overviews and ChatGPT answers cite this domain, via DataForSEO. Pick what to check, and see its price, under AI Visibility.",
  },
};

const MODULE_KEYS = Object.keys(MODULE_LABEL) as (keyof typeof MODULE_LABEL)[];

/** The browser's localStorage, or null where there is none or it refuses to be touched. */
export function settingsStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The page's own copy of a domain's settings (merged over the defaults), or the defaults. */
export function loadStoredConfig(domain: string): AuditConfig {
  return readLocalConfig(settingsStorage(), domain) ?? DEFAULT_AUDIT_CONFIG;
}

export function storeConfig(domain: string, config: AuditConfig): void {
  writeLocalConfig(settingsStorage(), domain, config);
}

/** A setting that's on or off: what it's called, what it does, and the switch. */
function Toggle({
  checked,
  onChange,
  label,
  help,
  icon,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  help?: string;
  icon?: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3" title={help}>
      <span className="flex min-w-0 flex-col gap-px">
        <span className="flex items-center gap-1.5 text-ink">
          {icon}
          {label}
        </span>
        {help && <span className="text-[11px] leading-4 text-ink2">{help}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </label>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  help,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  help?: string;
}) {
  const id = useId();
  const text = `${value.toLocaleString("en-US")}${suffix ? ` ${suffix}` : ""}`;
  return (
    <label className="flex flex-col gap-1" title={help}>
      <span className="flex items-center justify-between gap-2">
        <span className="text-ink">{label}</span>
        <span className="text-ink2">{text}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={text}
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

function Section({
  title,
  children,
  defaultOpen = false,
  badge,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  /** What's switched on inside, so it can be read without opening it. */
  badge?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section aria-label={title} className="border-b border-line last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-10 w-full cursor-pointer items-center gap-2 px-4 py-2 text-left hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
      >
        <span className="flex-1 font-semibold text-ink">{title}</span>
        {badge && <span className="text-ink2">{badge}</span>}
        <ChevronDown className={`size-3.5 shrink-0 text-ink3 ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && <div className="flex flex-col gap-3 px-4 pt-1 pb-4">{children}</div>}
    </section>
  );
}

/** Turns every check in a group on or off. */
function Group({ label, onAll }: { label: string; onAll: (on: boolean) => void }) {
  return (
    <div className="-mb-1 flex items-center justify-between gap-2">
      <h3 className="text-[11px] text-ink2">{label}</h3>
      <span className="-mr-2 flex">
        <button type="button" onClick={() => onAll(true)} aria-label={`Turn on all ${label} checks`} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
          All
        </button>
        <button type="button" onClick={() => onAll(false)} aria-label={`Turn off all ${label} checks`} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
          None
        </button>
      </span>
    </div>
  );
}

/**
 * One line under the panel's title: whose settings these are and that AI chat uses them too, or —
 * when the database did not answer — that they are kept on this page for now. A live region, so a
 * save that fails is read out once, not on every keystroke.
 */
function SyncLine({ domain, showIcon, sync }: { domain: string; showIcon: boolean; sync: AuditSettingsSync | null }) {
  if (!domain) return <p className="text-[11px] leading-4 text-ink2">Enter a domain to save its settings.</p>;
  const site = (
    <span className="[overflow-wrap:anywhere]">
      {showIcon && <SiteIcon site={domain} size={14} className="mr-1" />}
      {domain}
    </span>
  );
  if (sync === "local") {
    return (
      <div role="status" className="rounded-md bg-raise px-2.5 py-2 text-[11px] leading-4 text-ink">
        <StatusMark tone="mid" wrap>
          Kept on this page only for now: the app&apos;s database didn&apos;t answer. AI chat audits of {site}{" "}
          pick these up once they&apos;re saved (the next change, or the next time this page opens).
        </StatusMark>
      </div>
    );
  }
  return (
    <p role="status" className="text-[11px] leading-4 text-ink2">
      {sync === "saving" ? "Saving…" : <>Saved for {site}. AI chat audits of it use these settings too.</>}
    </p>
  );
}

/** The patterns in a box of text: one on each line, without the empty lines. */
export const patternsOf = (text: string): string[] => text.split("\n").filter(Boolean);

/**
 * One pattern on each line. It keeps the text exactly as typed, so Enter starts a new line. Built from
 * the saved patterns instead, the empty line would vanish at once and the next pattern would join the last.
 */
function PatternLines({ value, onChange, placeholder }: { value: string[]; onChange: (patterns: string[]) => void; placeholder: string }) {
  const saved = value.join("\n");
  const [text, setText] = useState(saved);
  // Follow the settings when something else changes them (a preset, Reset, another site). Not while the
  // text already means the same patterns, or a line being started would be lost.
  // Both sides leave out empty lines, so a saved empty line can't make this repeat forever.
  if (patternsOf(text).join("\n") !== patternsOf(saved).join("\n")) setText(saved);
  return (
    <textarea
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(patternsOf(e.target.value));
      }}
      rows={2}
      spellCheck={false}
      placeholder={placeholder}
      className="rn-in font-mono"
    />
  );
}

export function AuditConfigPanel({
  config,
  onChange,
  onClose,
  domain = "",
  showIcon = false,
  sync = null,
  aiInfo = { dataforseo: null, sections: [], indexed: null, savedAt: null },
}: {
  config: AuditConfig;
  /** A setState dispatch — updates MUST be functional, see `patch` below. */
  onChange: Dispatch<SetStateAction<AuditConfig>>;
  onClose?: () => void;
  /** The domain these settings belong to (shown in the save line). */
  domain?: string;
  /** The user has finished typing that domain, so its icon may be fetched. */
  showIcon?: boolean;
  /** Where the settings stand against the server's copy; null before anything was read or saved. */
  sync?: AuditSettingsSync | null;
  /** What the AI Visibility settings know before a run: DataForSEO set up, the last audit's folders. */
  aiInfo?: AiPlanInfo;
}) {
  /**
   * Always update from the previous value rather than the `config` prop. Toggling three
   * switches in the same tick used to keep only the last one, because each handler had
   * closed over the same stale `config`.
   */
  const patch = useCallback(
    (next: (prev: AuditConfig) => Partial<AuditConfig>) =>
      onChange((prev) => ({ ...prev, ...next(prev) })),
    [onChange],
  );
  const patchCrawl = useCallback(
    (next: Partial<AuditConfig["crawl"]>) => patch((prev) => ({ crawl: { ...prev.crawl, ...next } })),
    [patch],
  );
  const patchModules = useCallback(
    (next: Partial<AuditConfig["modules"]>) =>
      patch((prev) => ({ modules: { ...prev.modules, ...next } })),
    [patch],
  );
  const setCategory = useCallback(
    (key: IssueCategory, on: boolean) =>
      patch((prev) => ({ categories: { ...prev.categories, [key]: on } })),
    [patch],
  );

  const activeCategories = useMemo(
    () => ALL_CATEGORY_KEYS.filter((k) => config.categories[k]).length,
    [config.categories],
  );
  const activeModules = useMemo(() => MODULE_KEYS.filter((k) => config.modules[k]).length, [config.modules]);

  const setAllCategories = (group: IssueCategory[], on: boolean) =>
    patch((prev) => ({
      categories: {
        ...prev.categories,
        ...Object.fromEntries(group.map((k) => [k, on])),
      } as Record<IssueCategory, boolean>,
    }));

  const activePreset = Object.entries(AUDIT_PRESETS).find(([, p]) =>
    Object.entries(p.patch).every(
      ([k, v]) => config.crawl[k as keyof AuditConfig["crawl"]] === v,
    ),
  )?.[0];

  const activeSnippets = config.crawl.snippets.filter((s) => s.enabled).length;
  // Normalized here too: a config that reached the page some other way must not take the panel down.
  const aiScopes = useMemo(() => normalizeAiScopes(config.aiScopes), [config.aiScopes]);
  const aiPlan = useMemo(() => planAiScopes(aiScopes, config.modules.aiVisibility), [aiScopes, config.modules.aiVisibility]);
  const patchAiScopes = useCallback(
    (next: Partial<AuditConfig["aiScopes"]>) => patch((prev) => ({ aiScopes: { ...normalizeAiScopes(prev.aiScopes), ...next } })),
    [patch],
  );

  return (
    <div className="flex flex-col text-xs">
      <div className="flex flex-col gap-1.5 border-b border-line px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[13px] leading-5 font-semibold text-ink">Audit settings</h2>
          <span className="-mr-2 flex">
            <button type="button" onClick={() => onChange(DEFAULT_AUDIT_CONFIG)} title="Reset to defaults" className="rn-btn rn-btn-quiet rn-btn-sm px-2">
              Reset
            </button>
            {onClose && (
              <button type="button" onClick={onClose} title="Hide settings" className="rn-btn rn-btn-quiet rn-btn-sm px-2">
                Hide
              </button>
            )}
          </span>
        </div>
        <SyncLine domain={domain} showIcon={showIcon} sync={sync} />
      </div>

      {/* presets */}
      <div className="flex flex-col gap-2 border-b border-line px-4 py-3">
        <div role="group" aria-label="Preset" className="flex flex-wrap gap-1">
          {Object.entries(AUDIT_PRESETS).map(([key, preset]) => (
            <button key={key} type="button" aria-pressed={activePreset === key} onClick={() => patchCrawl(preset.patch)} title={preset.hint} className="rn-chip px-2">
              {preset.label}
            </button>
          ))}
        </div>
        <p className="text-[11px] leading-4 text-ink2">{activePreset ? AUDIT_PRESETS[activePreset].hint : "Your own mix of settings."}</p>
      </div>

      <Section title="Reports & checks" defaultOpen badge={`${activeCategories}/${ALL_CATEGORY_KEYS.length}`}>
        <Group label="SEO" onAll={(on) => setAllCategories(SEO_CATEGORY_KEYS, on)} />
        {SEO_CATEGORY_KEYS.map((key) => (
          <Toggle
            key={key}
            checked={config.categories[key]}
            onChange={(v) => setCategory(key, v)}
            label={CATEGORY_LABEL[key]}
            help={CATEGORY_HELP[key]}
          />
        ))}

        <Group label="GEO / AI" onAll={(on) => setAllCategories(GEO_CATEGORY_KEYS, on)} />
        {GEO_CATEGORY_KEYS.map((key) => (
          <Toggle
            key={key}
            checked={config.categories[key]}
            onChange={(v) => setCategory(key, v)}
            label={CATEGORY_LABEL[key]}
            help={CATEGORY_HELP[key]}
          />
        ))}
      </Section>

      <Section title="Data sources" badge={`${activeModules}/${MODULE_KEYS.length}`}>
        {MODULE_KEYS.map((key) => (
          <Toggle
            key={key}
            checked={config.modules[key]}
            onChange={(v) => patchModules({ [key]: v })}
            label={MODULE_LABEL[key].label}
            help={MODULE_LABEL[key].help}
            icon={key === "gsc" ? <BrandIcon name="google" size={18} showTitle={false} /> : undefined}
          />
        ))}
      </Section>

      <Section
        title="AI Visibility"
        badge={!config.modules.aiVisibility ? "Off" : aiInfo.dataforseo === false ? "Unavailable" : aiPlan.on ? `Up to ${usd(aiPlan.total)}` : "Nothing picked"}
      >
        <AiScopesSettings scopes={aiScopes} moduleOn={config.modules.aiVisibility} info={aiInfo} onChange={patchAiScopes} />
      </Section>

      <Section title="Crawl behaviour">
        <NumberField
          label="Max pages"
          value={config.crawl.maxPages}
          onChange={(v) => patchCrawl({ maxPages: v })}
          min={10}
          max={5000}
          step={10}
          help="Hard cap on how many URLs are fetched."
        />
        <NumberField
          label="Crawl depth"
          value={config.crawl.maxDepth}
          onChange={(v) => patchCrawl({ maxDepth: v })}
          min={0}
          max={10}
          help="How many clicks from the homepage to follow. 0 = seeds only."
        />
        <NumberField
          label="Concurrency"
          value={config.crawl.concurrency}
          onChange={(v) => patchCrawl({ concurrency: v })}
          min={1}
          max={20}
          help="Parallel fetches. Lower it if the site rate-limits you."
        />
        <NumberField
          label="Timeout"
          value={Math.round(config.crawl.timeoutMs / 1000)}
          onChange={(v) => patchCrawl({ timeoutMs: v * 1000 })}
          min={1}
          max={120}
          suffix="s"
          help="Per-request timeout."
        />
        <NumberField
          label="Delay between waves"
          value={config.crawl.delayMs}
          onChange={(v) => patchCrawl({ delayMs: v })}
          min={0}
          max={2000}
          step={50}
          suffix="ms"
          help="Politeness pause. Raise it for fragile or rate-limited servers."
        />
        <Toggle
          checked={config.crawl.renderJs}
          onChange={(v) => patchCrawl({ renderJs: v })}
          label="Render JavaScript"
          help="Uses the bundled crawl4ai browser. Required to detect JS-only content and real link positions."
        />
        <Toggle
          checked={config.crawl.respectRobots}
          onChange={(v) => patchCrawl({ respectRobots: v })}
          label="Respect robots.txt"
          help={`Leaves out what a site's robots.txt closes to crawlers. Switch it off only for a site of your own. A site that names ${OUR_BOT} is always obeyed.`}
        />
        <Toggle
          checked={config.crawl.includeSubdomains}
          onChange={(v) => patchCrawl({ includeSubdomains: v })}
          label="Follow subdomains"
          help="Also crawl blog.example.com, shop.example.com, and so on."
        />
        <Toggle
          checked={config.crawl.ignoreQueryStrings}
          onChange={(v) => patchCrawl({ ignoreQueryStrings: v })}
          label="Ignore query strings"
          help="Treat ?utm=… variants as the same page, so filters don't eat the page budget."
        />
        <Toggle
          checked={config.ignoreNonIndexable}
          onChange={(v) => patch(() => ({ ignoreNonIndexable: v }))}
          label="Skip non-indexable pages"
          help="Don't report issues on noindex or canonicalised-away pages."
        />
      </Section>

      <Section title="Custom JavaScript" badge={activeSnippets ? `${activeSnippets} on` : undefined}>
        <CustomJsEditor config={config} onChange={patch} />
      </Section>

      <Section title="URL filters & identity">
        <label className="rn-label">
          Include only (one regex per line)
          <PatternLines
            value={config.crawl.includePatterns}
            onChange={(includePatterns) => patchCrawl({ includePatterns })}
            placeholder={"/blog/\n/docs/"}
          />
        </label>
        <label className="rn-label">
          Exclude (one regex per line)
          <PatternLines
            value={config.crawl.excludePatterns}
            onChange={(excludePatterns) => patchCrawl({ excludePatterns })}
            placeholder={"/tag/\n\\\\?replytocom="}
          />
        </label>
        <label className="rn-label">
          User agent
          <input
            type="text"
            value={config.crawl.userAgent}
            onChange={(e) => patchCrawl({ userAgent: e.target.value })}
            spellCheck={false}
            className="rn-in font-mono"
          />
        </label>
      </Section>
    </div>
  );
}
