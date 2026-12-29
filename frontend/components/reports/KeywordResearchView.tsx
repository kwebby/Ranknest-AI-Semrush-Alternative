"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Award,
  ChartScatter,
  Database,
  Image as ImageIcon,
  LayoutGrid,
  LoaderCircle,
  MapPin,
  MessageCircleQuestionMark,
  MessagesSquare,
  Newspaper,
  ShoppingBag,
  Sparkles,
  Table2,
  TriangleAlert,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { toExportRows, type Column } from "@/components/ui/DataTable";
import { ExportButtons } from "@/components/data/ExportButtons";
import type { RowActionItem } from "@/components/actions/actionItems";
import { HistoryModal } from "@/components/history/HistoryModal";
import { useProperty } from "@/components/providers/PropertyProvider";
import { siteRefusal } from "@/lib/gsc/refusal";
import { siteName } from "@/lib/siteData";
import { TrendSpark } from "@/components/charts/TrendSpark";
import { EngineIcon } from "@/components/serp/EngineIcon";
import { EasyWins, NoDifficulty, TopicMap } from "@/components/serp/keywords/KeywordViews";
import { WIN_KD, WIN_VOLUME, topicKeyOf, topicsOf } from "@/components/serp/keywords/keywords";
import {
  Blank,
  ChipGroup,
  HistoryButton,
  KeysLink,
  NothingPicked,
  Notice,
  Working,
  useDetails,
  type Picked,
} from "@/components/serp/parts";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { downloadCsv } from "@/lib/export";
import { useLocations } from "@/lib/hooks/useLocations";
import { openAndRun } from "@/lib/pressed";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import { SERP_ENGINES } from "@/lib/serp/types";
import type { BrandKey } from "@/lib/brand-icons";
import { Figure, Figures, InspectorSection, useTopOnChange } from "./kit";
import { PickTable } from "./PickTable";
import type {
  KeywordIntent,
  KeywordReport,
  KeywordRow,
  KeywordSource,
} from "@/lib/keywords/types";

/**
 * Keyword Research — one seed keyword, four platforms, each with its own real
 * volume database.
 *
 * The column set is built per source rather than hidden with CSS: Bing has no
 * intent, Amazon has no 12-month history, only Google ships SERP features. The
 * table would otherwise be a wall of em-dashes.
 *
 * SPENDING: a search runs only when the user presses Research, or Enter in the box. Filters, both
 * extra views, picking a keyword and the details panel all use the keywords on screen. The icons in
 * the SERP column open the SERP Analyzer, which starts a paid run, as they always have. Nothing else
 * on this page does, so the details panel has no link there.
 */

type KeywordLayout = "table" | "wins" | "topics";

const VIEWS: PageView<KeywordLayout>[] = [
  { value: "table", label: "Keywords", icon: Table2 },
  { value: "wins", label: "Easy wins", icon: ChartScatter },
  { value: "topics", label: "Topics", icon: LayoutGrid },
];

interface SourceMeta {
  key: KeywordSource;
  label: string;
  brand?: BrandKey;
  volLabel: string;
  blurb: string;
}

const SOURCES: SourceMeta[] = [
  {
    key: "ai",
    label: "AI",
    volLabel: "AI search volume",
    blurb: "expands your seed into 30+ keywords, then scores their AI-assistant search volume",
  },
  {
    key: "google",
    label: "Google",
    brand: "google",
    volLabel: "Volume",
    blurb: "the seed + every long-tail (incl. questions) with volume, difficulty & intent",
  },
  {
    key: "bing",
    label: "Bing",
    brand: "bing",
    volLabel: "Bing volume",
    blurb: "related keywords with Bing search volume & CPC",
  },
  {
    key: "amazon",
    label: "Amazon",
    brand: "amazon",
    volLabel: "Amazon volume",
    blurb: "related product keywords with Amazon search volume",
  },
];

/** "commercial" as "Commercial". */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type MatchMode = "all" | "broad" | "phrase" | "questions" | "related";

const MATCH_MODES: { key: MatchMode; label: string; hint: string }[] = [
  { key: "all", label: "All", hint: "Every keyword returned" },
  { key: "broad", label: "Broad", hint: "Contains all your seed words (any order)" },
  { key: "phrase", label: "Phrase match", hint: "Contains your exact seed phrase" },
  { key: "questions", label: "Questions", hint: "Who / what / how / why / can …" },
  { key: "related", label: "Related", hint: "Semantically related — none of the seed words" },
];

const QUESTION_RE =
  /^(who|what|when|where|why|how|which|is|are|can|do|does|will|should|would|whose|whom)\b/;

const INTENTS: { value: KeywordIntent | "all"; label: string }[] = (
  ["all", "informational", "commercial", "transactional", "navigational"] as const
).map((value) => ({ value, label: capital(value) }));

const VOLUME_STEPS = [
  { label: "Any volume", value: 0 },
  { label: "100+", value: 100 },
  { label: "1K+", value: 1000 },
  { label: "10K+", value: 10000 },
  { label: "100K+", value: 100000 },
];

function SourceIcon({ s, size = 18 }: { s: KeywordSource; size?: number }) {
  const meta = SOURCES.find((x) => x.key === s);
  return meta?.brand ? <BrandIcon name={meta.brand} size={size} showTitle={false} /> : <Sparkles aria-hidden className="text-acc-ink" style={{ width: size - 4, height: size - 4 }} />;
}

/** "Rising (1,200 → 1,900)", or null without enough history. */
function trendWords(history: number[] | undefined): string | null {
  if (!history || history.length < 2) return null;
  const first = history[0];
  const last = history[history.length - 1];
  return `${last >= first ? "Rising" : "Falling"} (${formatNumber(first)} → ${formatNumber(last)})`;
}

function TrendCell({ data }: { data: number[] }) {
  const words = trendWords(data);
  if (!words) return DASH;
  const rising = data[data.length - 1] >= data[0];
  const Arrow = rising ? ArrowUp : ArrowDown;
  return (
    <span title={words} className="flex items-center gap-1">
      <TrendSpark points={data} tone={rising ? "up" : "down"} label={words} className="h-5 w-12" />
      <Arrow aria-hidden className={`size-3 shrink-0 ${rising ? "text-acc-ink" : "text-bad"}`} />
    </span>
  );
}

const DASH = <span className="text-ink3">—</span>;

const SERP_FEATURE_ICONS: { types: string[]; label: string; icon: LucideIcon }[] = [
  { types: ["ai_overview"], label: "AI Overview", icon: Sparkles },
  {
    types: ["featured_snippet", "answer_box"],
    label: "Featured snippet",
    icon: Award,
  },
  {
    types: ["people_also_ask"],
    label: "People Also Ask",
    icon: MessageCircleQuestionMark,
  },
  { types: ["video", "youtube"], label: "Video", icon: Video },
  { types: ["images"], label: "Image pack", icon: ImageIcon },
  {
    types: ["local_pack", "map", "hotels_pack"],
    label: "Local pack",
    icon: MapPin,
  },
  {
    types: ["popular_products", "shopping", "commercial_units", "product_considerations"],
    label: "Shopping",
    icon: ShoppingBag,
  },
  { types: ["top_stories"], label: "Top stories", icon: Newspaper },
  {
    types: ["discussions_and_forums"],
    label: "Discussions & forums",
    icon: MessagesSquare,
  },
];

function SerpFeatureCell({ features }: { features: string[] }) {
  const matched = featuresOf(features);
  if (matched.length === 0) return DASH;
  return (
    <span className="flex w-[72px] flex-wrap items-center gap-1 text-ink2">
      {matched.map((f) => (
        <span key={f.label} role="img" title={f.label} aria-label={f.label}>
          <f.icon aria-hidden className="size-3.5" />
        </span>
      ))}
    </span>
  );
}

/** The search features a keyword's results page shows. */
function featuresOf(features: string[] | undefined) {
  const present = new Set(features ?? []);
  return SERP_FEATURE_ICONS.filter((f) => f.types.some((t) => present.has(t)));
}

interface KeywordAsk {
  seed: string;
  source: KeywordSource;
  locationName: string;
  languageCode: string;
  /** Whose Brand Voice the AI source's keywords are suggested in. */
  property: string | null;
  /** Pass over a saved lookup ("Run again"). */
  fresh?: boolean;
}
/** What a lookup costs (POST /api/keywords/research with `quote`), and the approval for it. */
interface KeywordQuote {
  site: string | null;
  /** The same lookup is running: asking for it waits for that one, and nothing more is spent. */
  running: boolean;
  lines: string[];
  card?: string;
}
type Researched = KeywordReport & { saved?: { at: string }; joined?: boolean };
/** Errors the route explains in its own words (none of them spent anything). */
const SAID = new Set(["approval_required", "history_unknown", "spend_unknown", "held"]);

function useKeywordResearch() {
  const [report, setReport] = useState<Researched | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The route's own words when it refused the property, or explained why nothing was spent. */
  const [refused, setRefused] = useState<string | null>(null);
  /** The price question, open, for the lookup it was asked about. */
  const [asking, setAsking] = useState<{ req: KeywordAsk; quote: KeywordQuote } | null>(null);
  const [last, setLast] = useState<KeywordAsk | null>(null);

  const post = useCallback(async (body: Record<string, unknown>): Promise<{ json?: Record<string, unknown>; error?: string }> => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/keywords/research", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json();
      if (json && !json.error) return { json };
      setError(json?.error ?? "fetch_failed");
      setRefused(siteRefusal(json) ?? (SAID.has(json?.error) && typeof json.message === "string" ? json.message : null));
      return { error: json?.error ?? "fetch_failed" };
    } catch {
      setError("fetch_failed");
      setRefused(null);
      return { error: "fetch_failed" };
    } finally {
      setLoading(false);
    }
  }, []);

  /** Asks what the lookup costs, or opens the same one saved lately (free). Nothing is spent here. */
  const run = useCallback(
    async (req: KeywordAsk) => {
      if (!req.seed.trim()) return;
      setAsking(null);
      setLast(req);
      const { json } = await post({ ...req, quote: true });
      if (!json) setReport(null);
      else if (json.quote) setAsking({ req, quote: json.quote as KeywordQuote });
      else setReport(json as unknown as Researched); // a saved lookup, or sample data
    },
    [post],
  );

  /** The paid lookup, after a yes to its price. */
  const confirm = useCallback(async () => {
    if (!asking) return;
    const { req, quote } = asking;
    setAsking(null);
    const { json, error } = await post({ ...req, card: quote.card });
    if (json) setReport(json as unknown as Researched);
    // The approval ran out or the AI model changed: the price is asked again.
    else if (error === "approval_required") void run(req);
    else setReport(null);
  }, [asking, post, run]);

  return { report, loading, error, refused, run, asking, confirm, cancel: () => setAsking(null), last };
}

export function KeywordResearchView() {
  const router = useRouter();
  const { report, loading, error, refused, run, asking, confirm, cancel, last } = useKeywordResearch();
  const { countries, languages } = useLocations();
  const { selected } = useProperty();

  const [seed, setSeed] = useState("");
  const [source, setSource] = useState<KeywordSource>("ai");
  const [location, setLocation] = useState("United States");
  const [language, setLanguage] = useState("en");

  const countryOptions = countries.length
    ? countries.map((c) => ({ value: c.name, label: c.name }))
    : [{ value: "United States", label: "United States" }];
  const languageOptions = languages.length
    ? languages.map((l) => ({ value: l.code, label: l.name }))
    : [{ value: "en", label: "English" }];

  const [contains, setContains] = useState("");
  const [excludes, setExcludes] = useState("");
  const [intentFilter, setIntentFilter] = useState<KeywordIntent | "all">("all");
  const [matchMode, setMatchMode] = useState<MatchMode>("all");
  const [maxKd, setMaxKd] = useState(100);
  const [minVolume, setMinVolume] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [layout, setLayout] = useState<KeywordLayout>("table");
  // Limits the table to one topic, in the Topics view.
  const [topic, setTopic] = useState<string | null>(null);
  const [pickedWord, setPickedWord] = useState<string | null>(null);
  // Counts picks made in a chart, so the table turns to the page with that keyword.
  const [turnTo, setTurnTo] = useState(0);
  useTopOnChange(layout);

  // A fresh report resets every filter — carrying them over hides most of the new rows.
  useEffect(() => {
    setTopic(null);
    setPickedWord(null);
    setContains("");
    setExcludes("");
    setIntentFilter("all");
    setMatchMode("all");
    setMaxKd(100);
    setMinVolume(0);
  }, [report?.generatedAt]);

  const research = () => {
    if (!seed.trim() || loading) return;
    run({ seed, source, locationName: location, languageCode: language, property: selected?.siteUrl ?? null });
  };

  const rows = report?.rows ?? [];
  const reportSource: KeywordSource = report?.source ?? "ai";
  const isAi = reportSource === "ai";
  const hasKd = reportSource === "google" || reportSource === "bing";
  const hasIntent = reportSource === "google";
  const hasCpc = reportSource === "google" || reportSource === "bing";
  const volumeOf = useCallback((r: KeywordRow) => (isAi ? r.aiSearchVolume : r.searchVolume) ?? 0, [isAi]);
  const volLabel = SOURCES.find((s) => s.key === reportSource)?.volLabel ?? "Volume";

  const seedLower = (report?.seed ?? "").toLowerCase();
  const seedWords = seedLower.split(/\s+/).filter(Boolean);

  const filtersActive =
    contains.trim() !== "" ||
    excludes.trim() !== "" ||
    intentFilter !== "all" ||
    matchMode !== "all" ||
    maxKd < 100 ||
    minVolume > 0 ||
    topic !== null;

  const resetFilters = () => {
    setTopic(null);
    setContains("");
    setExcludes("");
    setIntentFilter("all");
    setMatchMode("all");
    setMaxKd(100);
    setMinVolume(0);
  };

  const filtered = useMemo(() => {
    let out = rows;

    const inc = contains.trim().toLowerCase();
    if (inc) out = out.filter((r) => r.keyword.toLowerCase().includes(inc));

    const exc = excludes.trim().toLowerCase();
    if (exc) out = out.filter((r) => !r.keyword.toLowerCase().includes(exc));

    if (hasIntent && intentFilter !== "all") out = out.filter((r) => r.intent === intentFilter);

    if (matchMode !== "all") {
      const matches = (keyword: string) => {
        const k = keyword.toLowerCase();
        switch (matchMode) {
          case "phrase":
            return !seedLower || k.includes(seedLower);
          case "questions":
            return QUESTION_RE.test(k);
          case "broad":
            return !seedWords.length || seedWords.every((w) => k.includes(w));
          case "related":
            return !seedWords.some((w) => k.includes(w));
          default:
            return true;
        }
      };
      out = out.filter((r) => matches(r.keyword));
    }

    if (hasKd && maxKd < 100)
      out = out.filter((r) => r.difficulty == null || r.difficulty <= maxKd);

    if (minVolume > 0) out = out.filter((r) => volumeOf(r) >= minVolume);

    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, contains, excludes, intentFilter, matchMode, maxKd, minVolume, hasIntent, hasKd, reportSource]);

  // Topics come from the keywords the other filters leave, so choosing one never hides the rest of the map.
  const topics = useMemo(() => topicsOf(filtered, report?.seed ?? "", volumeOf), [filtered, report?.seed, volumeOf]);
  const visible = useMemo(() => (topic === null ? filtered : filtered.filter((r) => topicKeyOf(r, topics) === topic)), [filtered, topic, topics]);

  const columns = useMemo<Column<KeywordRow>[]>(() => {
    const cols: Column<KeywordRow>[] = [
      {
        key: "keyword",
        label: "Keyword",
        render: (r) => (
          <span className="inline-flex flex-wrap items-center gap-x-2">
            <span className="font-medium">{r.keyword}</span>
            {r.isSeed && <span className="rn-tag">Seed</span>}
          </span>
        ),
        value: (r) => r.keyword,
        sortValue: (r) => r.keyword,
      },
      {
        key: "volume",
        label: volLabel,
        align: "right",
        render: (r) => {
          const v = isAi ? r.aiSearchVolume : r.searchVolume;
          return v == null ? DASH : <span className="font-medium">{formatNumber(v)}</span>;
        },
        value: (r) => volumeOf(r),
        // A missing volume prints "—" and sorts last; only the CSV writes it as 0.
        sortValue: (r) => (isAi ? r.aiSearchVolume : r.searchVolume) ?? null,
      },
    ];

    if (hasKd)
      cols.push({
        key: "difficulty",
        label: "KD",
        align: "right",
        render: (r) => r.difficulty ?? DASH,
        value: (r) => r.difficulty ?? 0,
        sortValue: (r) => r.difficulty ?? null,
      });

    if (hasIntent)
      cols.push({
        key: "intent",
        label: "Intent",
        render: (r) => <span className="text-ink2">{capital(r.intent)}</span>,
        value: (r) => r.intent,
        sortValue: (r) => r.intent,
      });

    if (hasCpc)
      cols.push({
        key: "cpc",
        label: "CPC",
        align: "right",
        render: (r) => (r.cpc == null ? DASH : `$${r.cpc.toFixed(2)}`),
        value: (r) => r.cpc ?? 0,
        sortValue: (r) => r.cpc ?? null,
      });

    if (reportSource !== "amazon")
      cols.push({
        key: "history",
        label: "12-mo trend",
        noSort: true,
        render: (r) => <TrendCell data={r.history} />,
        value: (r) => r.trendPct ?? 0,
      });

    if (reportSource === "google")
      cols.push({
        key: "serpFeatures",
        label: "SERP features",
        noSort: true,
        render: (r) => <SerpFeatureCell features={r.serpFeatures} />,
        value: (r) => r.serpFeatures.join(" "),
      });

    cols.push({
      key: "serp",
      label: "SERP",
      noSort: true,
      render: (r) => {
        const kw = r.keyword;
        return (
          <span className="flex items-center">
            {SERP_ENGINES.map((e) => (
              <button
                key={e.key}
                type="button"
                onClick={() =>
                  openAndRun(
                    (href) => router.push(href),
                    `/seo/serp-analyzer?keyword=${encodeURIComponent(kw)}&engine=${e.key}&location=${encodeURIComponent(location)}&language=${encodeURIComponent(language)}`,
                  )
                }
                title={`Analyze ${e.label} SERP for “${kw}”`}
                aria-label={`Analyze ${e.label} SERP for “${kw}”`}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc"
              >
                <EngineIcon engine={e.key} size={16} />
              </button>
            ))}
          </span>
        );
      },
    });

    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportSource, location, language]);

  // Add to notes · Copy · Ask AI: the row as the table reads it, plus the search it came from
  // (a volume means little without the platform and the country it was measured in).
  const rowItem = (r: KeywordRow): RowActionItem => {
    const volume = isAi ? r.aiSearchVolume : r.searchVolume;
    const trend = trendWords(r.history);
    const features = featuresOf(r.serpFeatures).map((f) => f.label);
    return {
      source: "Keyword research",
      title: r.keyword,
      fields: [
        [volLabel, volume == null ? null : formatNumber(volume)],
        ["KD", hasKd ? r.difficulty : null],
        ["Intent", hasIntent && r.intent !== "unknown" ? capital(r.intent) : null],
        ["CPC", hasCpc && r.cpc != null ? `$${r.cpc.toFixed(2)}` : null],
        ["12-mo trend", reportSource !== "amazon" ? trend : null],
        ["SERP features", reportSource === "google" && features.length ? features.join(", ") : null],
        ["Seed keyword", r.isSeed ? null : report?.seed],
        ["Platform", SOURCES.find((x) => x.key === reportSource)?.label],
        ["Location", report?.locationName],
      ],
    };
  };

  /** A keyword for the details panel: its numbers, its year of searches, and its search features. */
  const pickRow = (r: KeywordRow): Picked => {
    const item = rowItem(r);
    const history = reportSource !== "amazon" ? (r.history ?? []) : [];
    const top = Math.max(1, ...history);
    const words = trendWords(history);
    const features = reportSource === "google" ? featuresOf(r.serpFeatures) : [];
    return {
      id: r.keyword,
      kind: r.isSeed ? "Seed keyword" : "Keyword",
      item,
      drawn: ["12-mo trend", "SERP features"],
      more: (
        <>
          {words && (
            <InspectorSection title="12-mo trend">
              <p className="text-[11px] leading-4 text-ink2">{words}</p>
              <div role="img" aria-label={`Searches each month over 12 months. ${words}`} className="flex h-[72px] items-end gap-1">
                {history.map((n, i) => (
                  <span
                    key={i}
                    title={`${formatNumber(n)} searches`}
                    className={`min-w-0 flex-1 rounded-t-[2px] ${i === history.length - 1 ? "bg-acc" : "bg-s1"}`}
                    style={{ height: `${Math.max(4, Math.round((n / top) * 100))}%` }}
                  />
                ))}
              </div>
              <div className="flex justify-between text-[11px] text-ink2">
                <span>Oldest</span>
                <span>Latest</span>
              </div>
            </InspectorSection>
          )}
          {features.length > 0 && (
            <InspectorSection title="SERP features">
              <div className="flex flex-wrap gap-1">
                {features.map((f) => (
                  <span key={f.label} className="rn-tag">
                    <f.icon aria-hidden className="size-3" />
                    {f.label}
                  </span>
                ))}
              </div>
            </InspectorSection>
          )}
        </>
      ),
    };
  };

  const has = !loading && report ? report : null;
  const picked = has && pickedWord !== null ? rows.find((r) => r.keyword === pickedWord) : undefined;
  const usual = has ? (rows.find((r) => r.isSeed) ?? rows[0]) : undefined;
  const pickInChart = (r: KeywordRow) => {
    setPickedWord(r.keyword);
    setTurnTo((n) => n + 1);
  };

  const inspector = useDetails(
    picked ? pickRow(picked) : null,
    () => setPickedWord(null),
    usual ? pickRow(usual) : null,
    <NothingPicked title="Keyword details">
      Each platform has its own search volume database, so the same keyword can have four different volumes.
    </NothingPicked>,
  );

  const platform = isAi ? "AI assistants" : capital(reportSource);
  const exportName = `keyword-research-${reportSource}-${report?.seed}`;
  const exportCsv = () => {
    const { headers, data } = toExportRows(columns, visible);
    downloadCsv(exportName, headers, data);
  };

  return (
    <>
      {has && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={visible.length ? exportCsv : undefined}
          exportLabel="Export keywords as CSV"
          ask={`Which keywords related to “${has.seed}” should I go after first, and why?`}
        />
      )}
      <Frame
        title="Keyword Research"
        subtitle="Enter one seed keyword and pick a platform — each source has its own real search-volume database."
        actions={<HistoryButton onClick={() => setHistoryOpen(true)} />}
        inspector={inspector}
        inspectorLabel="Keyword details"
      >
        <section aria-label="Search" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Seed keyword"
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && research()}
              placeholder="e.g. running shoes"
              className="rn-in w-auto min-w-0 flex-[1_1_240px]"
            />
            <button type="button" onClick={research} disabled={!seed.trim() || loading} aria-busy={loading || undefined} className="rn-btn rn-btn-pri">
              {loading && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Research
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label="Platform" className="flex flex-wrap gap-1">
              {SOURCES.map((s) => (
                <button key={s.key} type="button" aria-pressed={source === s.key} onClick={() => setSource(s.key)} title={s.blurb} className="rn-chip h-8 px-2">
                  <SourceIcon s={s.key} />
                  {s.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <SearchableSelect value={location} onChange={setLocation} options={countryOptions} placeholder="Country" />
              <SearchableSelect
                value={language}
                onChange={setLanguage}
                options={languageOptions}
                placeholder="Language"
                widthClass="w-32"
              />
            </div>
          </div>
        </section>

        {asking && !loading && (
          <section aria-label="Price" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs leading-[18px]">
            <p className="font-semibold">
              Research “{asking.req.seed}”{asking.quote.site ? ` for ${siteName(asking.quote.site)}` : ""}
            </p>
            {asking.quote.running ? <p>This lookup is already running: waiting for it costs nothing more.</p> : asking.quote.lines.map((line) => <p key={line}>{line}</p>)}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void confirm()} className="rn-btn rn-btn-pri rn-btn-sm">
                {asking.quote.running ? "Wait for it" : "Run lookup"}
              </button>
              <button type="button" onClick={cancel} className="rn-btn rn-btn-sm">
                Cancel
              </button>
            </div>
          </section>
        )}

        {!loading && report?.saved && last && (
          <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-ink2">
            Opened your saved lookup from {new Date(report.saved.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}. Nothing was spent.
            <button type="button" onClick={() => void run({ ...last, fresh: true })} className="rn-btn rn-btn-quiet rn-btn-sm">
              Run again
            </button>
          </p>
        )}
        {!loading && report?.joined && <p role="status" className="text-xs text-ink2">This lookup was already running, so this waited for it. Nothing more was spent.</p>}

        {loading && <Working>Finding keywords…</Working>}

        {!loading && error && (
          <Notice tone="bad" status={error === "not_configured" ? "Not set up" : "Failed"} action={error === "not_configured" ? <KeysLink /> : undefined}>
            {error === "not_configured"
              ? "Keyword data isn’t configured. Add your Keyword & SERP Data credentials in Settings → API Keys."
              : (refused ?? "Couldn’t run keyword research. Please try again.")}
          </Notice>
        )}

        {has && (
          <>
            {isAi && (
              <p className="flex items-start gap-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs leading-[18px] text-ink">
                <Sparkles aria-hidden className="mt-0.5 size-3.5 shrink-0 text-acc-ink" />
                <span>
                  AI expanded <b className="font-semibold">“{has.seed}”</b> into{" "}
                  <b className="font-semibold">{has.aiGenerated ?? 0}</b> related keywords, then scored all{" "}
                  <b className="font-semibold">{has.totals.count}</b> with live AI search-volume data.
                </span>
              </p>
            )}

            {has.note && (
              <p className="flex items-start gap-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs leading-[18px] text-ink">
                {has.demo ? (
                  <span className="rn-tag shrink-0">
                    <Database aria-hidden className="size-3" /> Demo
                  </span>
                ) : (
                  <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-mid" />
                )}
                <span>{has.note}</span>
              </p>
            )}

            <Figures label="Totals">
              <Figure label="Keywords found">{formatNumber(has.totals.count)}</Figure>
              <Figure
                label={`Total ${isAi ? "AI" : reportSource === "bing" ? "Bing" : reportSource === "amazon" ? "Amazon" : "search"} volume`}
              >
                {compactNumber(has.totals.totalVolume)}
              </Figure>
              <Figure label="Platform">
                <span className="flex items-center gap-2">
                  <SourceIcon s={reportSource} size={22} />
                  {platform}
                </span>
              </Figure>
            </Figures>

            <section aria-label="Filters" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs text-ink2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <input
                  aria-label="Contains"
                  value={contains}
                  onChange={(e) => setContains(e.target.value)}
                  placeholder="Contains…"
                  className="rn-in w-auto min-w-0 flex-[1_1_130px]"
                />
                <input
                  aria-label="Does not contain"
                  value={excludes}
                  onChange={(e) => setExcludes(e.target.value)}
                  placeholder="Does not contain…"
                  className="rn-in w-auto min-w-0 flex-[1_1_150px]"
                />
                <span className="flex flex-wrap items-center gap-2">
                  Match
                  <ChipGroup label="Match" options={MATCH_MODES} value={matchMode} onChange={setMatchMode} />
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <label className="flex items-center gap-2">
                  Min volume
                  <select value={minVolume} onChange={(e) => setMinVolume(Number(e.target.value))} className="rn-in min-h-7 w-auto py-1 pl-2 pr-1">
                    {VOLUME_STEPS.map((v) => (
                      <option key={v.value} value={v.value}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>

                {hasKd && (
                  <label className="flex items-center gap-2">
                    Max difficulty
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={maxKd}
                      onChange={(e) => setMaxKd(Number(e.target.value))}
                      className="w-16 accent-acc focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
                    />
                    <span className="w-8 text-ink">{maxKd >= 100 ? "Any" : `≤${maxKd}`}</span>
                  </label>
                )}

                {hasIntent && (
                  <span className="flex min-w-0 items-center gap-2">
                    Intent
                    <Segmented size="sm" label="Intent" options={INTENTS} value={intentFilter} onChange={setIntentFilter} />
                  </span>
                )}
              </div>
            </section>

            {layout === "wins" &&
              (hasKd ? (
                <EasyWins
                  rows={visible}
                  volumeOf={volumeOf}
                  picked={pickedWord}
                  onPick={pickInChart}
                  onFilter={() => {
                    setMaxKd(WIN_KD);
                    setMinVolume(Math.max(WIN_VOLUME, minVolume));
                  }}
                />
              ) : (
                <NoDifficulty platform={platform} plural={isAi} onTopics={() => setLayout("topics")} />
              ))}
            {layout === "topics" && topics.length > 0 && (
              <TopicMap
                topics={topics}
                seed={has.seed}
                volumeOf={volumeOf}
                scored={hasKd}
                topic={topic}
                onTopic={setTopic}
                picked={pickedWord}
                onPick={pickInChart}
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink2">
                <span>
                  <b className="font-semibold text-ink">{visible.length}</b> keyword
                  {visible.length === 1 ? "" : "s"}
                  {filtersActive && <span> (of {rows.length})</span>}
                </span>
                {topic !== null && (
                  <button type="button" aria-pressed onClick={() => setTopic(null)} aria-label="Show every topic" className="rn-chip">
                    Topic: {topics.find((t) => t.key === topic)?.label ?? "none left"} <X aria-hidden />
                  </button>
                )}
                {filtersActive && (
                  <button type="button" onClick={resetFilters} className="rn-btn rn-btn-quiet rn-btn-sm">
                    <X aria-hidden /> Reset · {visible.length}/{rows.length}
                  </button>
                )}
              </div>
              <ExportButtons name={exportName} columns={columns} rows={visible} />
            </div>

            {/* A table in its own box leaves room for the pages below it, so they and its header are in view together. */}
            <section
              aria-label="Keywords"
              className="min-w-0 rounded-lg border border-line bg-panel [&_[data-table-scroll=scrolls]]:max-h-[max(260px,calc(var(--page-h)_-_212px))]!"
            >
              <div className="[&_:is(th,td):not(:first-child,:last-child)]:px-1">
                <PickTable
                  columns={columns}
                  rows={visible}
                  rowKey={(r) => r.keyword}
                  picked={pickedWord}
                  onPick={(r) => setPickedWord(r.keyword)}
                  turnTo={turnTo}
                  pageSize={25}
                  emptyMessage="No keywords match these filters."
                  actions={rowItem}
                />
              </div>
            </section>
          </>
        )}

        {!loading && !report && !error && (
          <Blank title="Start with one keyword">
            Type a seed keyword, pick a platform (AI, Google, Bing or Amazon), and hit{" "}
            <b className="font-semibold text-ink">Research</b> to discover related keywords with that platform’s real search
            volume.
          </Blank>
        )}
      </Frame>

      <HistoryModal tool="keyword" open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </>
  );
}
