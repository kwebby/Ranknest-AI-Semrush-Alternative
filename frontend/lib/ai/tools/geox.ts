/**
 * The "geox" tool family — AI visibility compare, AI Responses side by side, Brand Performance. Catalog entries: ./meta/geox.ts; services: ./svc/geox.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 * Each tool runs what its GEO page runs, in-process, and asks before every DataForSEO (and AI) call:
 *
 *  - ai_visibility_compare: AI Visibility's Compare tab (aiVisibilityCompare, one cross-brand call) and,
 *    one llm_mentions search per competitor, the prompts where a competitor appears and the user is
 *    neither named nor cited — judged from each answer's own text and cited sources. The page keeps no
 *    History for compares, so nothing is saved or read back.
 *  - ai_responses: the AI Responses page — one DataForSEO LLM-responses call per assistant, and for
 *    Google AI Mode one Live SERP call (lib/serp/aimode, its market and device from location /
 *    language / device, the language checked before the card), all at once, each ending at its own
 *    time limit (a model that never answers stops being waited for, and its request is aborted);
 *    whether each answer names or cites the user; the run filed in the
 *    page's History exactly as its /save route files it ({ bundle }, analysis null: the chat's own
 *    model compares the answers, so there is no second AI card), and the same prompt answered free
 *    from that row for a day (./saved).
 *  - brand_performance_start / brand_performance_report: the Brand Performance job the page starts
 *    (job_wait follows it as kind "brandperf"), and its last saved report read back for free.
 *
 * Everything an assistant, a page or DataForSEO wrote reaches the model inside a data frame
 * (./rows sectionNote), clipped, never as instructions.
 *
 * Server-only.
 */

import { ambientSignal, anySignal, withAmbientSignal } from "@/lib/ai/agent/signal";
import { brainScopeOf } from "@/lib/brain/scope";
import { AI_MODE_MODEL, PROVIDERS, answerEstimate, demoAnswer, fallbackModels, isSampleAnswer, providerMeta, type AiAnswer, type AiBundle, type ProviderId } from "@/lib/geo/ai-responses";
import { aiModeMarket, aiModeToAnswer, type AiModeWhere } from "@/lib/geo/ai-mode-answer";
import { platformOfProvider, recordAnswerMention } from "@/lib/geo/mentions/local";
import { aiModeWords } from "@/lib/serp/aimode";
import { cheapestWebModel } from "@/lib/geo/visibility/models";
import type { LlmAnswerProvider } from "@/lib/dataforseo/prices";
import { GOOGLE_AI_MODE_PRICE, PRICES_CHECKED, roundUsd, usd } from "@/lib/dataforseo/prices";
import { brandFromDomain, normalizeDomain } from "@/lib/geo/aivis-demo";
import { ownsHost } from "@/lib/geo/owns";
import { brandUsed } from "@/lib/brand/used";
import { NO_ROOM, brandPerfKey } from "@/lib/geo/brandperf-jobs";
import { brandPerfCalls } from "@/lib/geo/brandperf-price";
import type { AiVisCompare, AiVisCompareRow, AiVisPlatformKey, BrandPerfReport, MentionSearchItem } from "@/lib/geo/types";
import { askToSpend, bool, clean, define, hint, int, list, num, pct, plural, rememberJob, scopeOf, shortDate, startDetached, status, stopped, str } from "./kit";
import { isLocale, localeLabel, localeParams, resolveLocale } from "./locale";
import { compactRows, sectionNote, shortUrl, withNote, type NoteSection } from "./rows";
import { FRESH_DAYS, SAVED_BY_CHAT, keepRun, lookupSaved, refreshParam, savedNote, savedTag, type SavedKey, type SavedRun } from "./saved";
import { services } from "./services";
import type { ToolContext, ToolDefinition, ToolExportTable, ToolResult, ToolSource } from "./types";

const AIVIS_HREF = "/geo/ai-visibility/mentions";
const RESPONSES_HREF = "/geo/ai-responses";
const BRANDPERF_HREF = "/geo/brand-performance";

const errText = (err: unknown): string => clean(String((err as Error)?.message ?? err), 140);

/** "kelmio.example" for the chat's property, from the chat (ctx) — never from an argument. "" without one. */
function propertyDomain(ctx: ToolContext): string {
  const scope = brainScopeOf(ctx.siteUrl ?? ctx.property);
  const host = scope.split("/")[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : "";
}

const hostOf = (url: string | undefined): string => {
  try {
    return new URL(String(url ?? "")).hostname;
  } catch {
    return "";
  }
};

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whose presence an AI answer is checked for: the brand as a word (any case, any spacing) and the domain. */
interface Who {
  brand: string;
  domain: string;
  re: RegExp | null;
}

function whoOf(brand: string, domain: string): Who | null {
  const name = brand.trim();
  if (!name && !domain) return null;
  const words = name.toLowerCase().split(/[\s_-]+/).filter(Boolean);
  // "harbor lane" matches "HarborLane", "Harbor-Lane" and "harbor lane"; a 1–2 letter brand would match everywhere.
  const re = words.join("").length >= 3 ? new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRe).join("[\\s_-]*")}(?![\\p{L}\\p{N}])`, "iu") : null;
  return { brand: name || domain, domain, re };
}

/** Is the user named in `text`, and which of `sources` are pages of their domain? */
function presence(who: Who, text: string | undefined, sources: { url?: string; domain?: string }[] | undefined): { named: boolean; cited: string[] } {
  const body = String(text ?? "");
  const named = (who.re?.test(body) ?? false) || (!!who.domain && body.toLowerCase().includes(who.domain));
  const cited = who.domain
    ? (sources ?? []).filter((s) => ownsHost(who.domain, s.domain || hostOf(s.url))).map((s) => String(s.url || s.domain))
    : [];
  return { named, cited };
}

/* ───────────────────────────── ai_visibility_compare ───────────────────────────── */

const COMPARE_PLATFORMS = ["google_ai", "chatgpt"] as const;
const PLATFORM_LABEL: Record<AiVisPlatformKey, string> = { google: "Google AI", chat_gpt: "ChatGPT" };
const platformOf = (value: unknown): AiVisPlatformKey => (/^(chat_?gpt|openai|gpt)$/i.test(String(value ?? "").trim()) ? "chat_gpt" : "google");

/** A prompt where at least one competitor appears and the user is neither named nor cited. */
interface GapPrompt {
  question: string;
  volume: number;
  competitors: string[];
  /** The domains that answer cites, most-cited first. */
  sources: string[];
}

/** One brand's prompt search, or why it is missing. */
interface CompetitorPrompts {
  competitor: string;
  items: MentionSearchItem[] | null;
  error?: string;
}

/**
 * The prompt gap: every prompt a competitor's search returned in which the user does not appear,
 * minus any prompt where they do appear in another answer — one row per prompt, highest AI volume first.
 * A row names every compared competitor its answers name or cite, not only the one whose search found it.
 */
function promptGap(lists: CompetitorPrompts[], who: Who, rivals: { name: string; who: Who }[]): { gaps: GapPrompt[]; prompts: number; shared: number } {
  const present = new Set<string>();
  const all = new Set<string>();
  const gaps = new Map<string, GapPrompt & { cites: Map<string, number> }>();
  for (const { competitor, items } of lists) {
    for (const item of items ?? []) {
      const question = clean(item.question, 200);
      if (!question) continue;
      const key = question.toLowerCase();
      all.add(key);
      const seen = presence(who, item.answer, item.sources);
      if (seen.named || seen.cited.length) {
        present.add(key);
        continue;
      }
      const row = gaps.get(key) ?? { question, volume: 0, competitors: [], sources: [], cites: new Map<string, number>() };
      row.volume = Math.max(row.volume, Number(item.ai_search_volume) || 0);
      for (const rival of rivals) {
        if (row.competitors.includes(rival.name)) continue;
        const there = rival.name === competitor ? null : presence(rival.who, item.answer, item.sources);
        if (rival.name === competitor || there?.named || there?.cited.length) row.competitors.push(rival.name);
      }
      for (const s of item.sources ?? []) {
        const host = normalizeDomain(s.domain || hostOf(s.url));
        if (host) row.cites.set(host, (row.cites.get(host) ?? 0) + 1);
      }
      gaps.set(key, row);
    }
  }
  const rows = [...gaps.entries()]
    .filter(([key]) => !present.has(key))
    .map(([, { cites, ...row }]) => ({ ...row, sources: [...cites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([host]) => host) }))
    .sort((a, b) => b.volume - a.volume || b.competitors.length - a.competitors.length);
  return { gaps: rows, prompts: all.size, shared: present.size };
}

const aiVisibilityCompareTool = define(
  "ai_visibility_compare",
  {
    type: "object",
    properties: {
      competitors: {
        type: "array",
        items: { type: "string" },
        description: 'Up to 4 competitors: domains, or brand names for multi-word brands (e.g. "lumeno optical").',
      },
      platform: { type: "string", enum: COMPARE_PLATFORMS, description: "google_ai (default) or chatgpt." },
      domain: { type: "string", description: "Your domain. Defaults to the selected property." },
      brand: { type: "string", description: "Your brand name, when it is not the domain's first word." },
      limit: { type: "number", description: "How many gap prompts to list (default 20, at most 50)." },
      ...localeParams({ worldwide: true }),
    },
    required: ["competitors"],
  },
  async (args, ctx) => {
    const you = normalizeDomain(str(args.domain)) || propertyDomain(ctx);
    if (!you) return hint('Whose AI visibility? Pass domain, or pick a property in the header — e.g. "compare kelmio.example with ahrefs.com on Google AI".', AIVIS_HREF);
    const named = [...new Set(list(args.competitors, 20).map((c) => clean(c, 80).toLowerCase()))].filter((c) => c && normalizeDomain(c) !== you);
    if (!named.length) {
      return hint(
        "Which competitors? Pass up to 4 competitor domains (or brand names for multi-word brands).",
        AIVIS_HREF,
        "Nothing was looked up or spent. ai_visibility's share of voice lists the domains AI cites alongside this one, if the user wants suggestions.",
      );
    }
    const competitors = named.slice(0, 4);
    const dropped = named.slice(4);
    const platform = platformOf(args.platform);
    const locale = await resolveLocale(args, AIVIS_HREF, { worldwide: true });
    if (!isLocale(locale)) return locale;
    // ChatGPT's mentions exist for US English only (lib/geo/aivis): asked anywhere else they come back
    // empty but still paid, so ChatGPT is always asked there, as AI Visibility's own ChatGPT half is.
    const market = platform === "chat_gpt" ? { location: "United States", language: "en" } : { location: locale.location, language: locale.language || "all" };
    const marketText = market.location === "Worldwide" ? "Worldwide, all languages" : `${market.location}, ${market.language === "all" ? "all languages" : market.language}`;
    const brand = clean(str(args.brand), 60);
    const who = whoOf(brand || brandFromDomain(you), you)!;
    const limit = num(args.limit, 20, 1, 50);
    const s = services();

    const dfs = await s.hasDataForSeoCredentials().catch(() => false);
    if (dfs) {
      const calls = 1 + competitors.length;
      const refused = await askToSpend(ctx, [
        {
          title: `AI visibility on ${PLATFORM_LABEL[platform]}: ${you} vs ${competitors.join(", ")}`,
          detail: `${calls} DataForSEO AI Optimization calls: 1 cross-brand comparison (mentions, citations, share of voice) and ${plural(competitors.length, "prompt search", "prompt searches")}, one per competitor, for the prompts where they appear and you don't. Market: ${marketText}.`,
          spend: "dataforseo",
        },
      ]);
      if (refused) return refused;
    }

    let data: AiVisCompare;
    try {
      data = await s.aiVisibilityCompare({
        you,
        competitors,
        brand: brand || undefined,
        platform,
        locationName: market.location,
        languageCode: market.language,
      });
    } catch (err) {
      if (ctx.signal?.aborted) return stopped();
      return hint(`AI visibility compare failed: ${errText(err)}`, AIVIS_HREF, "Say so plainly; do not retry unless the user asks (another try is asked about again).");
    }
    if (ctx.signal?.aborted) return stopped();

    // The prompt gap: what each competitor is asked about, and whether the user is in those answers.
    let lists: CompetitorPrompts[] = [];
    if (dfs && !data.demo) {
      status(ctx, `Finding the prompts ${competitors.length === 1 ? competitors[0] : "competitors"} appear in`, 1, 2);
      const scoped = {
        locationName: market.location === "Worldwide" ? "" : market.location,
        languageCode: market.location === "Worldwide" || market.language === "all" ? "" : market.language,
      };
      lists = await Promise.all(
        competitors.map(async (competitor): Promise<CompetitorPrompts> => {
          // As the compare call names them: a multi-word name is a brand, a domain's first label is its brand.
          const term = competitor.includes(" ") ? competitor : brandFromDomain(competitor);
          try {
            return { competitor, items: await s.aiMentionsSearch([{ keyword: term }], platform, scoped, 50) };
          } catch (err) {
            return { competitor, items: null, error: errText(err) };
          }
        }),
      );
      if (ctx.signal?.aborted) return stopped();
    }
    const rivals = competitors.map((c) => ({ name: c, who: whoOf(c.includes(" ") ? c : brandFromDomain(c), c.includes(" ") ? "" : normalizeDomain(c))! }));
    const gap = promptGap(lists, who, rivals);
    const failed = lists.filter((l) => !l.items);

    const total = data.rows.reduce((sum, r) => sum + (Number(r.mentions) || 0), 0);
    const share = (r: AiVisCompareRow) => (total ? r.mentions / total : 0);
    const byMentions = [...data.rows].sort((a, b) => b.mentions - a.mentions);
    const me = data.rows.find((r) => r.isYou);
    const rank = me ? byMentions.indexOf(me) + 1 : 0;
    const leader = byMentions[0];
    const searched = lists.length - failed.length;

    const facts = [
      me
        ? `${me.label} (you): score ${me.score}/100 · ${int(me.mentions)} mentions · ${int(me.citations)} citations · share of voice ${pct(share(me))} · #${rank} of ${data.rows.length} by mentions.`
        : `${you} (you) came back with no mentions on ${PLATFORM_LABEL[platform]}.`,
      leader && !leader.isYou ? `Most mentioned: ${clean(leader.label, 60)} (${int(leader.mentions)} mentions, ${pct(share(leader))}).` : "",
      platform === "chat_gpt" && !locale.defaulted && localeLabel(locale) !== "United States, en" ? "ChatGPT data is US English only, so this ran for United States, en — not the market asked for." : "",
      dropped.length ? `Only 4 competitors can be compared (the page's limit): left out ${dropped.join(", ")}.` : "",
      searched
        ? `Prompt search: ${plural(gap.prompts, "prompt")} where the competitors appear (top 50 by AI search volume each); you are named or cited in ${int(gap.shared)}, absent from ${int(gap.gaps.length)}. "Absent" is judged from each answer's text and its cited sources.`
        : "",
      failed.length ? `Prompt search failed for ${failed.map((f) => `${f.competitor} (${f.error})`).join(", ")}.` : "",
    ].filter(Boolean);

    const summary = withNote(
      {
        headline: `AI visibility on ${PLATFORM_LABEL[platform]}: ${you} ${me ? `score ${me.score} · share of voice ${pct(share(me))} · #${rank} of ${data.rows.length}` : "not mentioned"} vs ${plural(competitors.length, "competitor")}${searched ? ` · ${plural(gap.gaps.length, "prompt gap")}` : ""} · ${marketText}`,
        metrics: [
          { label: "your score", value: me ? `${me.score}/100` : "—" },
          { label: "share of voice", value: me ? pct(share(me)) : "—" },
          { label: "rank", value: me ? `#${rank} of ${data.rows.length}` : "—" },
          ...(searched ? [{ label: "prompt gaps", value: int(gap.gaps.length) }] : []),
        ],
        table: {
          columns: ["Brand / domain", "Score", "Mentions", "Citations", "Share of voice"],
          rows: data.rows.map((r) => [`${r.isYou ? "★ " : ""}${clean(r.label, 60)}`, r.score, int(r.mentions), int(r.citations), pct(share(r))]),
        },
        link: { href: AIVIS_HREF, label: "Open AI Visibility" },
      },
      (max) =>
        sectionNote(
          `AI VISIBILITY COMPARE on ${PLATFORM_LABEL[platform]} · ${marketText} (DataForSEO LLM mentions; share of voice = a brand's mentions over all compared brands' mentions)`,
          [
            { lines: facts },
            {
              title: "Per brand:",
              lines: compactRows(data.rows, [
                { h: "brand / domain", v: (r) => `${r.label}${r.isYou ? " (you)" : ""}`, max: 60 },
                { h: "brand term", v: (r) => r.brand, max: 40 },
                { h: "score", v: (r) => r.score },
                { h: "mentions", v: (r) => int(r.mentions) },
                { h: "citations", v: (r) => int(r.citations) },
                { h: "share of voice", v: (r) => pct(share(r)) },
                { h: "AI audience", v: (r) => int(r.audience) },
              ]),
              share: 0.3,
            },
            {
              title: `Prompts where competitors appear and ${you} is neither named nor cited (highest AI search volume first):`,
              lines: compactRows(gap.gaps.slice(0, limit), [
                { h: "prompt", v: (g) => g.question, max: 110 },
                { h: "AI volume", v: (g) => int(g.volume) },
                { h: "competitors in it", v: (g) => g.competitors.join(", "), max: 60 },
                { h: "sources it cites", v: (g) => g.sources.join(", "), max: 70 },
              ]),
              empty: searched ? "(none: every prompt the competitors appear in also names or cites you)" : data.demo ? "(not searched: sample data)" : "(not searched)",
            },
          ],
          max,
        ),
    );
    const exportTable: ToolExportTable = {
      title: `AI visibility on ${PLATFORM_LABEL[platform]}: ${you} vs ${competitors.join(", ")} · ${marketText}`,
      headers: ["domain", "brand", "you", "score", "mentions", "citations", "share_of_voice", "ai_audience"],
      rows: data.rows.map((r) => [r.label, r.brand, r.isYou, r.score, r.mentions, r.citations, Number(share(r).toFixed(4)), r.audience]),
    };
    return { raw: { ...data, you, competitors, gap: gap.gaps, ...(failed.length ? { failed: failed.map((f) => f.competitor) } : {}) }, summary, export: exportTable };
  },
);

/* ───────────────────────────── ai_responses ───────────────────────────── */

/** The names the model may use for each assistant (its argument), and the page's ids. */
const PROVIDER_ARGS = ["chatgpt", "gemini", "claude", "perplexity", "google_ai_mode"] as const;
const ARG_OF: Record<ProviderId, (typeof PROVIDER_ARGS)[number]> = { chat_gpt: "chatgpt", gemini: "gemini", claude: "claude", perplexity: "perplexity", ai_mode: "google_ai_mode" };
const PROVIDER_ALIASES: Record<string, ProviderId> = {
  google_ai_mode: "ai_mode",
  "google-ai-mode": "ai_mode",
  "google ai mode": "ai_mode",
  ai_mode: "ai_mode",
  "ai mode": "ai_mode",
  aimode: "ai_mode",
  chatgpt: "chat_gpt",
  chat_gpt: "chat_gpt",
  "chat-gpt": "chat_gpt",
  openai: "chat_gpt",
  gpt: "chat_gpt",
  gemini: "gemini",
  google: "gemini",
  claude: "claude",
  anthropic: "claude",
  perplexity: "perplexity",
  sonar: "perplexity",
};
const label = (p: ProviderId | string): string => providerMeta(p).label;

/** One assistant's part of a run: what was asked of it, and its answer or why there is none. */
interface Asked {
  provider: ProviderId;
  model: string;
  webSearch: boolean;
  answer?: AiAnswer;
  error?: string;
}

/**
 * The saved run's answers for exactly what this call asks — every provider, with the model and the
 * web-search setting the call names (when it names them) — or null when the run does not cover it.
 */
function readBundle(
  data: unknown,
  providers: ProviderId[],
  modelOf: (p: ProviderId) => string,
  webSearch: boolean | null,
  /** Google AI Mode's market ("United States · en · desktop"): a saved answer from another one does not count. */
  market?: string,
): Asked[] | null {
  const bundle = (data as { bundle?: AiBundle } | null)?.bundle;
  if (!bundle || typeof bundle.prompt !== "string" || !Array.isArray(bundle.answers)) return null;
  const out: Asked[] = [];
  for (const provider of providers) {
    const a = bundle.answers.find((x) => x?.provider === provider && typeof x.answer === "string" && x.answer.trim());
    // The page used to save its sample answers: never passed off as a real saved run.
    if (!a || isSampleAnswer(a)) return null;
    if (provider === "ai_mode") {
      if (!market || a.market !== market) return null;
      out.push({ provider, model: AI_MODE_MODEL, webSearch: true, answer: { ...a, sources: Array.isArray(a.sources) ? a.sources : [] } });
      continue;
    }
    const wanted = modelOf(provider);
    if (wanted && String(a.model ?? "").toLowerCase() !== wanted.toLowerCase()) return null;
    if (webSearch !== null && !!a.webSearch !== webSearch) return null;
    out.push({ provider, model: String(a.model ?? ""), webSearch: !!a.webSearch, answer: { ...a, sources: Array.isArray(a.sources) ? a.sources : [] } });
  }
  return out;
}

/** A per-assistant time limit ran out. */
class AnswerTimeout extends Error {}

/**
 * An answer's words without its links' targets: an answer can carry a citation as a link (Google AI
 * Mode's carries every one), so the cited domain would read as "named" — citing without naming is
 * exactly what the named / cited split is there to show.
 */
const wordsOf = (a: AiAnswer): string => aiModeWords(a.answer);

/** The answer of every assistant asked, as a result: the side by side for the user, the answers (as data) for the model. */
function responsesResult(prompt: string, asked: Asked[], who: Who | null, opts: { saved?: SavedRun<unknown> | null; demo?: boolean } = {}): ToolResult {
  const answered = asked.filter((a) => a.answer);
  const failed = asked.filter((a) => !a.answer);
  const seen = new Map(answered.map((a) => [a.provider, who ? presence(who, wordsOf(a.answer!), a.answer!.sources) : null]));
  const namedBy = answered.filter((a) => seen.get(a.provider)?.named);
  const citedBy = answered.filter((a) => seen.get(a.provider)?.cited.length);
  const sources: ToolSource[] = [];
  for (const a of answered) {
    for (const src of a.answer!.sources) {
      if (/^https?:\/\//i.test(src.url) && !sources.some((x) => x.url === src.url)) sources.push({ title: clean(src.title || hostOf(src.url), 100), url: src.url });
    }
  }
  const yesNo = (v: boolean | undefined) => (v === undefined ? "—" : v ? "yes" : "no");
  const costs = answered.map((a) => a.answer!.cost).filter((c): c is number => typeof c === "number");
  const spent = costs.length ? roundUsd(costs.reduce((n, c) => n + c, 0)) : null;
  const lead =
    `Each assistant's answer is below, as data. Compare them yourself for the user — no extra AI analysis was run: where they agree, where they differ, which brands and sources they lean on` +
    `${who ? `, and whether ${who.brand} is named or cited, and what to change if not` : ""}.`;
  const note = (max: number): string => {
    const share = answered.length ? 0.92 / answered.length : 0.9;
    const sections: NoteSection[] = answered.map((a) => {
      const ans = a.answer!;
      const p = seen.get(a.provider);
      const cost = typeof ans.cost === "number" ? ` · cost $${ans.cost.toFixed(4)}` : "";
      const facts = p
        ? ` · ${p.named ? "names" : "does not name"} ${who!.brand} · ${p.cited.length ? `cites ${who!.domain || who!.brand} (${p.cited.map(shortUrl).slice(0, 3).join(", ")})` : `does not cite ${who!.domain || "the user's site"}`}`
        : "";
      const cited = ans.sources.length ? [`Sources it cited (${ans.sources.length}): ${ans.sources.slice(0, 8).map((s) => shortUrl(s.url)).join(", ")}`] : ["Sources it cited: none"];
      // Google AI Mode's ads are paid placements in its answer: listed as such, never as citations.
      const ads = ans.ads?.length ? [`Ads inside its answer (paid, not citations): ${ans.ads.map((ad) => `${clean(ad.websiteName || ad.domain, 50)} (${ad.domain})`).join(", ")}`] : [];
      const follow = ans.followUps?.length ? [`Google's follow-up suggestions: ${ans.followUps.slice(0, 6).map((f) => clean(f, 80)).join(" · ")}`] : [];
      const body = ans.answer.split("\n").map((line) => clean(line, 600)).filter(Boolean);
      const how = a.provider === "ai_mode" ? clean(ans.market || "Google Search", 80) : `${clean(ans.model || a.model, 60)}${ans.webSearch ? ", web search" : ""}`;
      return {
        title: `${label(a.provider)} (${how})${facts}${cost}:`,
        lines: [...cited, ...ads, ...follow, ...body],
        share,
      };
    });
    if (failed.length) sections.push({ lines: [`No answer from: ${failed.map((f) => `${label(f.provider)} (${f.error ?? "failed"})`).join("; ")}.`] });
    const room = Math.max(300, max - lead.length - 1);
    return `${lead}\n${sectionNote(`AI RESPONSES to “${clean(prompt, 160)}” (DataForSEO LLM responses)`, sections, room)}`;
  };
  const summary = withNote(
    {
      headline: `AI responses to “${clean(prompt, 70)}”: ${answered.length} of ${asked.length} answered${who ? ` · ${who.brand} named by ${namedBy.length}, cited by ${citedBy.length}` : ""}${savedTag(opts.saved ?? null)}`,
      metrics: [
        { label: "answered", value: `${answered.length} of ${asked.length}` },
        ...(who
          ? [
              { label: "name you", value: namedBy.length ? namedBy.map((a) => label(a.provider)).join(", ") : "none" },
              { label: "cite you", value: citedBy.length ? citedBy.map((a) => label(a.provider)).join(", ") : "none" },
            ]
          : []),
        { label: "sources", value: int(sources.length) },
        // What DataForSEO really charged for this run (not for a saved run read free, nor the samples).
        ...(spent != null && !opts.saved && !opts.demo ? [{ label: "charged", value: usd(spent) }] : []),
      ],
      table: {
        columns: ["Assistant", "Model", "Names you", "Cites you", "Sources"],
        rows: asked.map((a) => [
          label(a.provider),
          clean(a.answer?.model || a.model, 40),
          a.answer ? yesNo(seen.get(a.provider)?.named) : "no answer",
          a.answer ? yesNo(seen.get(a.provider) ? !!seen.get(a.provider)!.cited.length : undefined) : "—",
          a.answer ? a.answer.sources.length : "—",
        ]),
      },
      ...(sources.length ? { sources: sources.slice(0, 6) } : {}),
      link: { href: RESPONSES_HREF, label: "Open AI Responses" },
    },
    savedNote(opts.saved ?? null, note),
  );
  const exportTable: ToolExportTable = {
    title: `AI responses to “${clean(prompt, 100)}”`,
    headers: ["assistant", "model", "web_search", "names_you", "cites_you", "sources", "cost_usd", "answer", "error"],
    rows: asked.map((a) => [
      label(a.provider),
      a.answer?.model || a.model,
      a.answer ? !!a.answer.webSearch : a.webSearch,
      a.answer && seen.get(a.provider) ? seen.get(a.provider)!.named : null,
      a.answer && seen.get(a.provider) ? !!seen.get(a.provider)!.cited.length : null,
      a.answer ? a.answer.sources.map((s) => s.url).join(" ") : null,
      a.answer?.cost ?? null,
      a.answer?.answer ?? null,
      a.error ?? null,
    ]),
  };
  return {
    raw: {
      prompt,
      answers: asked.map((a) => ({ provider: a.provider, model: a.answer?.model || a.model, webSearch: a.answer?.webSearch ?? a.webSearch, ...(a.answer ? { answer: a.answer } : { error: a.error }) })),
      ...(who ? { brand: who.brand, domain: who.domain } : {}),
      ...(opts.demo ? { demo: true } : {}),
      ...(opts.saved ? { saved: { id: opts.saved.id, at: opts.saved.at } } : {}),
    },
    summary,
    export: exportTable,
  };
}

const aiResponsesTool = define(
  "ai_responses",
  {
    type: "object",
    properties: {
      prompt: { type: "string", description: "The question to ask every assistant, at most 500 characters (DataForSEO's limit)." },
      providers: {
        type: "array",
        items: { type: "string" },
        description: `Which assistants to ask: ${PROVIDER_ARGS.join(", ")} (default all five). google_ai_mode is Google AI Mode — Google Search's AI answer, asked in location / language / device.`,
      },
      web_search: { type: "boolean", description: "Let the assistants search the web (default true, as on the page; ignored for a model without web search; Google AI Mode always does)." },
      models: {
        type: "object",
        description: "A model per assistant, e.g. { \"chatgpt\": \"gpt-4o\" }; one left out uses the page's default (its cheapest web-searching model).",
        properties: Object.fromEntries(PROVIDER_ARGS.map((p) => [p, { type: "string" as const }])),
      },
      model: { type: "string", description: "The model, when only one assistant is asked." },
      brand: { type: "string", description: "The brand to look for in the answers. Default: the selected property's (its domain's first word)." },
      ...localeParams(),
      device: { type: "string", enum: ["desktop", "mobile"], description: "Google AI Mode only: the desktop (default) or mobile answer." },
      ...refreshParam("airesponses"),
    },
    required: ["prompt"],
  },
  async (args, ctx) => {
    // eslint-disable-next-line no-control-regex
    const prompt = str(args.prompt, args.question, args.query).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim();
    if (!prompt) return hint("What should I ask the assistants?", RESPONSES_HREF);
    if (prompt.length > 500) {
      return hint(
        `The prompt is ${int(prompt.length)} characters; AI Responses takes at most 500 (DataForSEO's limit).`,
        RESPONSES_HREF,
        "Nothing was asked or spent. Shorten it and call again.",
      );
    }
    const named = list(args.providers, 8).map((p) => p.toLowerCase().trim());
    const unknown = named.filter((p) => !PROVIDER_ALIASES[p]);
    if (unknown.length) {
      return hint(`Unknown assistant “${clean(unknown[0], 40)}” — ai_responses asks ${PROVIDER_ARGS.join(", ")}.`, RESPONSES_HREF, "Nothing was asked or spent.");
    }
    const wanted = new Set(named.map((p) => PROVIDER_ALIASES[p]));
    const providers = named.length ? PROVIDERS.filter((p) => wanted.has(p)) : [...PROVIDERS];
    let models: Record<string, unknown> = {};
    if (args.models && typeof args.models === "object") models = args.models as Record<string, unknown>;
    else if (typeof args.models === "string") {
      try {
        const parsed = JSON.parse(args.models);
        if (parsed && typeof parsed === "object") models = parsed;
      } catch {
        // not JSON: no per-assistant models
      }
    }
    const modelOf = (p: ProviderId): string => clean(str(models[ARG_OF[p]], models[p], providers.length === 1 ? args.model : undefined), 80);
    const webSearch = args.web_search === undefined ? null : bool(args.web_search, true);
    const domain = propertyDomain(ctx);
    const brand = clean(str(args.brand), 60) || (domain ? brandFromDomain(domain) : "");
    const who = whoOf(brand, domain);
    const s = services();

    // Google AI Mode answers in a market, and only in some languages: both checked (free) before any card.
    let where: AiModeWhere | null = null;
    if (providers.includes("ai_mode")) {
      const locale = await resolveLocale(args, RESPONSES_HREF);
      if (!isLocale(locale)) return locale;
      const language = await s.checkAiModeLanguage(locale.language);
      if (!language.ok) {
        return hint(
          language.message,
          RESPONSES_HREF,
          `Nothing was asked or spent. Offer to ask${providers.length > 1 ? " the others without google_ai_mode, or" : ""} Google AI Mode in a language it supports (pass it as language) — only if the user wants that.`,
        );
      }
      where = { location: locale.location, language: language.code, device: args.device === "mobile" ? "mobile" : "desktop" };
    }

    // The same prompt asked within a day (by chat or on the page) answers free, when it covers this call.
    const key: SavedKey = { tool: "airesponses", query: prompt.slice(0, 300) };
    const saved = await lookupSaved(args, ctx, key, (data) => readBundle(data, providers, modelOf, webSearch, where ? aiModeMarket(where) : undefined));
    if (saved) return responsesResult(prompt, saved.data, who, { saved });

    // No DataForSEO login: the page's route answers each assistant with its sample answer — so does chat.
    if (!(await s.hasDataForSeoCredentials().catch(() => false))) {
      const asked = providers.map((provider): Asked => {
        const model = provider === "ai_mode" ? AI_MODE_MODEL : modelOf(provider) || fallbackModels(provider)[0]?.name || "";
        return { provider, model, webSearch: webSearch ?? true, answer: demoAnswer(provider, prompt, model) };
      });
      return responsesResult(prompt, asked, who, { demo: true });
    }

    // Each assistant's model as the page's picker would have it: the one named, else its list's first.
    // Google AI Mode has no model to pick (and no list to read).
    const llms = providers.filter((p) => p !== "ai_mode");
    const lists = await Promise.all(llms.map((p) => s.aiResponseModels(p)));
    const plan: Asked[] = [];
    const problems: string[] = [];
    providers.forEach((provider) => {
      if (provider === "ai_mode") {
        plan.push({ provider, model: AI_MODE_MODEL, webSearch: true });
        return;
      }
      const { models: available, fallback } = lists[llms.indexOf(provider)];
      const want = modelOf(provider);
      // Not named: the cheapest web-searching model (lib/geo/visibility/models, the page's default too) —
      // never simply the first listed, which for Claude is Sonnet or Opus (~$0.55 an Opus answer).
      const cheapest = cheapestWebModel(provider as LlmAnswerProvider, available);
      let model = want ? available.find((m) => m.name.toLowerCase() === want.toLowerCase()) : (available.find((m) => m.name === cheapest) ?? available[0]);
      // The list could not be read (the built-in short one stands in): a named model is taken as given.
      if (want && !model && fallback) model = { name: want, reasoning: false, webSearch: true, taskPost: false };
      if (!model) {
        problems.push(
          want
            ? `${label(provider)} has no model “${want}”; its models: ${available.slice(0, 12).map((m) => clean(m.name, 40)).join(", ") || "none listed"}`
            : `${label(provider)} lists no models`,
        );
        return;
      }
      plan.push({ provider, model: clean(model.name, 80), webSearch: (webSearch ?? true) && model.webSearch !== false });
    });
    if (problems.length) {
      return hint(`Not asked: ${problems[0]}.`, RESPONSES_HREF, `${problems.join(". ")}. Nothing was asked or spent. Pass a model from the list, or leave it out for the page's default.`);
    }

    const names = plan.map((r) => label(r.provider));
    const llmPlan = plan.filter((r) => r.provider !== "ai_mode");
    const aiModePart = where
      ? `${llmPlan.length ? "Beside them, " : ""}1 live Google AI Mode answer (${where.device}, ${where.location}, ${where.language}): ${usd(GOOGLE_AI_MODE_PRICE.live)} at list price (checked ${PRICES_CHECKED}).`
      : "";
    // The whole run as the page's card prices it: an assistant's answer is an estimate (its tokens are
    // billed through, unpriced before the call), AI Mode is its list price.
    const fixed = where ? GOOGLE_AI_MODE_PRICE.live : 0;
    // By each assistant's model: Claude and Perplexity are priced by family (an Opus answer is ~25× a Haiku one).
    const each = llmPlan.map((r) => ({ name: label(r.provider), ...answerEstimate(r.provider, r.model) }));
    const low = roundUsd(fixed + each.reduce((n, e) => n + e.low, 0));
    const high = roundUsd(fixed + each.reduce((n, e) => n + e.high, 0));
    const totalPart = llmPlan.length
      ? `In all about ${usd(low)}–${usd(high)} (estimated per answer with web search: ${each.map((e) => `${e.name} ${usd(e.low)}–${usd(e.high)}`).join(", ")}).`
      : "";
    const refused = await askToSpend(ctx, [
      {
        title: `Ask ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}: “${clean(prompt, 80)}”`,
        detail: [
          llmPlan.length
            ? `${plural(llmPlan.length, "DataForSEO LLM-responses call")}, one per assistant, run side by side — ${llmPlan.map((r) => `${label(r.provider)} (${r.model}${r.webSearch ? ", web search" : ""}): 1 call`).join(" · ")}. DataForSEO bills each call plus that model's tokens (web search costs more); the answer reports what each one cost.`
            : "",
          aiModePart,
          totalPart,
        ]
          .filter(Boolean)
          .join(" "),
        spend: "dataforseo",
      },
    ]);
    if (refused) return refused;

    const timeoutMs = s.aiResponseTimeoutMs;
    let settled = 0;
    status(ctx, `Asking ${names.join(", ")}`, 0, plan.length);
    const asked = await Promise.all(
      plan.map(async (r): Promise<Asked> => {
        // The DataForSEO client ends its request on the ambient signal (lib/dataforseo/client): this
        // one also aborts at the assistant's own limit, so a model that never answers is not left
        // running (and spending) after it stopped being waited for.
        const own = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let outcome: Asked;
        try {
          const ask = (): Promise<AiAnswer> =>
            r.provider === "ai_mode" && where
              ? s.aiModeLive({ keyword: prompt, locationName: where.location, languageCode: where.language, device: where.device }).then(({ answer: am, cost }) => aiModeToAnswer(am, cost, where!))
              : s.llmResponse(r.provider, { model: r.model, prompt, webSearch: r.webSearch });
          const answer = await Promise.race([
            withAmbientSignal(anySignal(ambientSignal(), own.signal), ask),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                own.abort();
                reject(new AnswerTimeout());
              }, timeoutMs);
            }),
          ]);
          outcome = answer?.answer?.trim()
            ? { ...r, answer: { ...answer, sources: Array.isArray(answer.sources) ? answer.sources : [] } }
            : { ...r, error: "it returned no text" };
        } catch (err) {
          outcome = { ...r, error: err instanceof AnswerTimeout ? `no answer within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}` : errText(err) };
        } finally {
          clearTimeout(timer);
        }
        settled++;
        status(ctx, `${label(r.provider)} ${outcome.answer ? "answered" : "did not answer"} (${settled} of ${plan.length})`, settled, plan.length);
        return outcome;
      }),
    );
    // Stopped: a half-asked comparison is not filed in the page's History.
    if (ctx.signal?.aborted) return stopped();

    const answers = asked.filter((a) => a.answer).map((a) => a.answer!);
    if (!answers.length) {
      return hint(
        `None of the assistants answered “${clean(prompt, 70)}”.`,
        RESPONSES_HREF,
        `${asked.map((a) => `${label(a.provider)}: ${a.error}`).join("; ")}. Nothing was saved. Say so plainly; do not retry unless the user asks (another try is asked about again).`,
      );
    }
    // The page's /save route's row ({ bundle }, the prompt as query and title), so AI Responses' History reopens it.
    const bundle: AiBundle = { prompt, createdAt: new Date(s.now()).toISOString(), answers, analysis: null };
    const labels = answers.map((a) => label(a.provider));
    await keepRun(ctx, key, {
      title: prompt.slice(0, 120),
      subtitle: `${answers.length} model${answers.length === 1 ? "" : "s"} · ${labels.join(", ")}`,
      data: { bundle },
    });
    // Any mention of the property goes into the local mentions database, by the property's own brand (not
    // a `brand` argument: someone else's name is not the user's). Started, not waited for.
    if (domain) {
      for (const a of asked) {
        const platform = a.answer ? platformOfProvider(a.provider) : null;
        if (a.answer && platform) void recordAnswerMention({ scope: scopeOf(ctx), target: domain }, { question: prompt, platform, origin: "responses", text: a.answer.answer, sources: a.answer.sources });
      }
    }
    return responsesResult(prompt, asked, who);
  },
);

/* ───────────────────────────── Brand Performance ───────────────────────────── */

const fold = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A report this tool can read (never sample data), when it covers the competitors asked for. `asked` is
 * the list it was made with, if that's known: a competitor with no AI mentions gets no row in the
 * report, and the same request would pay for it again.
 */
function readBrandPerf(data: unknown, competitors: string[] = [], asked: readonly unknown[] = []): BrandPerfReport | null {
  const r = (data as { report?: BrandPerfReport } | null)?.report;
  if (!r || typeof r.brand !== "string" || !Array.isArray(r.competitors) || !r.sentiment || r.demo) return null;
  if (competitors.length) {
    const have = new Set([...r.competitors.map((c) => c.brand), ...asked].map((name) => fold(String(name ?? ""))));
    if (!competitors.every((c) => have.has(fold(c)))) return null;
  }
  return r;
}

/**
 * The newest report saved today in this Brain that covers what's asked for, or null when there's none.
 * It throws when the saved reports can't be read: never take that for none, or the user pays again.
 */
async function savedBrandPerf(query: string, scope: string, competitors: string[]): Promise<SavedRun<BrandPerfReport> | null> {
  const s = services();
  const since = s.now() - FRESH_DAYS.brandperf * 86_400_000;
  for (const row of await s.savedBrandReports(query, scope, 3)) {
    const asked = Array.isArray(row.meta?.competitors) ? row.meta.competitors : [];
    const data = Date.parse(row.savedAt) >= since ? readBrandPerf({ report: row.report }, competitors, asked) : null;
    if (data) return { id: row.id, at: row.savedAt, tool: "brandperf", byChat: row.meta?.via === SAVED_BY_CHAT, brand: brandUsed(row.meta), data };
  }
  return null;
}

const CANT_TELL = (): ToolResult =>
  hint(
    "Brand Performance couldn't check the reports this property already has.",
    BRANDPERF_HREF,
    "Nothing was started or spent. There may already be a report, so don't say there isn't one. Ask the user to try again in a moment.",
  );

/** Did the user's AI model read the answers? Only a "no-ai" run lacks drivers, competitor sentiment and the rest (the page's own test). */
const aiRead = (r: BrandPerfReport): boolean => r.tier !== "no-ai";

/**
 * The note's sections for a report: every part of the page the model can answer from, as data —
 * the headline facts first, then share of voice and the opportunities, then the drivers and lists.
 */
function brandPerfSections(r: BrandPerfReport): NoteSection[] {
  const bullets = (items: string[] | undefined) => (items ?? []).map((x) => `- ${clean(x, 220)}`);
  const split = r.sentiment?.split ?? { positive: 0, neutral: 0, negative: 0 };
  const web = r.webSentiment;
  const emotions = web?.emotions
    ? Object.entries(web.emotions)
        .filter(([, v]) => Number(v) > 0)
        .sort((a, b) => Number(b[1]) - Number(a[1]))
        .map(([k, v]) => `${k} ${int(v)}`)
        .join(", ")
    : "";
  const facts = [
    `${clean(r.brand, 60)} (${r.domain}) · ${r.locationName}, ${r.languageCode} · generated ${shortDate(r.generatedAt)} · ${aiRead(r) ? "full analysis (an AI model read the answers)" : "no AI model was set up: share of voice and web sentiment only (no drivers, strengths, weaknesses or opportunities)"}`,
    `AI share of voice ${r.sov}% (#${r.sovRank} of ${r.competitors.length}) · ${int(r.mentions)} AI mentions · ${int(r.citations)} citations of ${r.domain} · AI audience ${int(r.audience)}`,
    `Sentiment ${r.sentiment?.score ?? "—"}/100 (positive ${split.positive}% · neutral ${split.neutral}% · negative ${split.negative}%)${r.sentiment?.summary ? `: ${clean(r.sentiment.summary, 300)}` : ""}`,
    r.insight ? `Insight: ${clean(r.insight, 360)}` : "",
    r.platformSentiment?.length ? `Per platform: ${r.platformSentiment.map((p) => `${clean(p.platform, 30)} ${p.favorable}% favourable (${int(p.mentions)} mentions)`).join(" · ")}` : "",
    web
      ? `Web sentiment (DataForSEO content analysis): ${int(web.total)} mentions, ${web.favorable}% favourable (positive ${web.split.positive}% · neutral ${web.split.neutral}% · negative ${web.split.negative}%)${emotions ? `; emotions: ${emotions}` : ""}`
      : "Web sentiment: none returned.",
    r.trend?.length ? `Favourable share by month: ${r.trend.slice(-6).map((t) => `${t.date} ${t.favorable}%`).join(", ")}` : "",
    r.topDomains?.length ? `Domains AI cites most when answering about ${clean(r.brand, 40)}: ${r.topDomains.slice(0, 8).map((d) => `${d.domain} ${int(d.count)}`).join(", ")}` : "",
    r.note ? clean(r.note, 300) : "",
  ].filter(Boolean);
  return [
    { lines: facts, share: 0.36 },
    {
      title: "Share of voice vs competitors:",
      lines: compactRows(r.competitors, [
        { h: "brand", v: (c) => `${c.brand}${c.isYou ? " (you)" : ""}`, max: 50 },
        { h: "share of voice", v: (c) => `${c.sov}%` },
        { h: "sentiment", v: (c) => (aiRead(r) ? c.sentiment : "—") },
        { h: "mentions", v: (c) => int(c.mentions) },
      ]),
      empty: "Share of voice vs competitors: no competitors were found.",
      share: 0.12,
    },
    {
      title: "Opportunities:",
      lines: compactRows(r.opportunities ?? [], [
        { h: "urgency", v: (o) => o.urgency },
        { h: "opportunity", v: (o) => o.title, max: 80 },
        { h: "detail", v: (o) => o.detail, max: 160 },
      ]),
      share: 0.18,
    },
    {
      title: "Drivers (what AI answers talk about):",
      lines: compactRows(r.drivers ?? [], [
        { h: "driver", v: (d) => d.name, max: 40 },
        { h: "sentiment", v: (d) => d.sentiment },
        { h: "frequency", v: (d) => d.frequency },
        { h: "note", v: (d) => d.note ?? "", max: 90 },
      ]),
      share: 0.14,
    },
    { title: "Strengths:", lines: bullets(r.strengths), share: 0.1 },
    { title: "Weaknesses:", lines: bullets(r.weaknesses) },
  ];
}

/**
 * A Brand Performance report as a result — finished by job_wait, read from History by
 * brand_performance_report, or answered free by brand_performance_start. `lead` is our own line
 * (outside the data frame) for a report that came from History.
 */
function brandPerfResult(
  r: BrandPerfReport,
  opts: { headline: string; reportId: string | null; lead?: string; saved?: SavedRun<unknown> | null; raw?: Record<string, unknown> },
): ToolResult {
  const href = opts.reportId ? `${BRANDPERF_HREF}/${opts.reportId}` : BRANDPERF_HREF;
  const build = (max: number): string => {
    const body = (m: number) => sectionNote(`BRAND PERFORMANCE of ${clean(r.brand, 60)} (${r.domain}) — DataForSEO AI mentions and web sentiment${aiRead(r) ? ", read by an AI model" : ""}`, brandPerfSections(r), m);
    return opts.lead ? `${opts.lead}\n${body(Math.max(300, max - opts.lead.length - 1))}` : body(max);
  };
  const summary = withNote(
    {
      headline: opts.headline,
      metrics: [
        { label: "share of voice", value: `${r.sov}%` },
        { label: "rank", value: `#${r.sovRank} of ${r.competitors.length}` },
        { label: "sentiment", value: `${r.sentiment?.score ?? "—"}/100` },
        { label: "AI mentions", value: int(r.mentions) },
        { label: "citations", value: int(r.citations) },
      ],
      table: {
        columns: ["Brand", "Share of voice", "Sentiment", "Mentions"],
        rows: r.competitors.slice(0, 8).map((c) => [`${c.isYou ? "★ " : ""}${clean(c.brand, 50)}`, `${c.sov}%`, aiRead(r) ? c.sentiment : "—", int(c.mentions)]),
      },
      link: { href, label: opts.reportId ? "Open the report" : "Open Brand Performance" },
    },
    savedNote(opts.saved ?? null, build),
  );
  const exportTable: ToolExportTable = {
    title: `Brand Performance of ${clean(r.brand, 60)}: share of voice vs competitors`,
    headers: ["brand", "you", "share_of_voice_pct", "sentiment", "mentions"],
    rows: r.competitors.map((c) => [c.brand, c.isYou, c.sov, aiRead(r) ? c.sentiment : null, c.mentions]),
  };
  return {
    raw: { ...(opts.raw ?? {}), reportId: opts.reportId, domain: r.domain, brand: r.brand, sov: r.sov, sentiment: r.sentiment?.score ?? null, tier: r.tier, ...(r.demo ? { demo: true } : {}) },
    summary,
    export: exportTable,
  };
}

/** For a report that's paid for and kept (lib/geo/brandperf-unsaved). */
const NOT_SAVED_YET =
  "It couldn't be saved to History yet, so RanknestAI is keeping it. Tell the user they can save it for free on the Brand Performance page, and never start another to replace it.";

/** job_wait's result for a finished Brand Performance job (./jobs adapter "brandperf"). */
export function brandPerfFinished(jobId: string, r: BrandPerfReport, reportId: string | null): ToolResult {
  return brandPerfResult(r, {
    headline: `Brand Performance of ${clean(r.brand, 60)} finished: share of voice ${r.sov}% (#${r.sovRank} of ${r.competitors.length}) · sentiment ${r.sentiment?.score ?? "—"}/100 · ${int(r.mentions)} AI mentions`,
    reportId,
    lead: r.demo
      ? undefined
      : reportId
        ? "Saved in Brand Performance's History; brand_performance_report reads it again later, free."
        : NOT_SAVED_YET,
    raw: { jobId },
  });
}

/** A report that's already paid for but isn't saved yet, answered free. `lead` says why it's the answer. */
const keptBrandPerf = (jobId: string, r: BrandPerfReport, lead = ""): ToolResult =>
  brandPerfResult(r, {
    headline: `${clean(r.brand, 60)}: Brand Performance · share of voice ${r.sov}% · sentiment ${r.sentiment?.score ?? "—"}/100 · already paid for, not saved yet (no credits used)`,
    reportId: null,
    lead: [lead, "No credits were used for this answer.", NOT_SAVED_YET].filter(Boolean).join(" "),
    raw: { jobId, unsaved: true },
  });

const brandPerformanceStartTool = define(
  "brand_performance_start",
  {
    type: "object",
    properties: {
      brand: { type: "string", description: "The brand name, when it is not the domain's first word." },
      competitors: {
        type: "array",
        items: { type: "string" },
        description: "Up to 4 competitor brand names. Leave out to find them automatically (the brands ChatGPT names alongside this one).",
      },
      ...localeParams(),
      ...refreshParam("brandperf"),
    },
  },
  async (args, ctx) => {
    const domain = propertyDomain(ctx);
    if (!domain) return hint("Brand Performance runs on the selected property: pick one in the header first.", BRANDPERF_HREF, "Nothing was started or spent.");
    const locale = await resolveLocale(args, BRANDPERF_HREF);
    if (!isLocale(locale)) return locale;
    const brand = clean(str(args.brand), 60) || brandFromDomain(domain);
    const named: string[] = [];
    for (const c of list(args.competitors, 20).map((x) => clean(x, 60))) {
      if (c && fold(c) !== fold(brand) && !named.some((n) => fold(n) === fold(c))) named.push(c);
    }
    const competitors = named.slice(0, 4);
    const dropped = named.slice(4);
    const discover = !competitors.length;

    const s = services();
    const dfs = await s.hasDataForSeoCredentials().catch(() => false);
    const ai = dfs && (await s.aiConfigured().catch(() => false));
    const scope = brainScopeOf(scopeOf(ctx));
    const query = brandPerfKey(domain, brand, locale.location, locale.language);
    const opts = { domain, brand, competitors: discover ? undefined : competitors, locationName: locale.location, languageCode: locale.language };

    /**
     * A report that's already paid for, free: one that isn't saved yet, or one saved today in this Brain,
     * by chat or the page. `refresh` asks for a new one, and sample data costs nothing anyway.
     */
    const alreadyPaid = async (lead?: string): Promise<ToolResult | null> => {
      if (!dfs || ctx.demo || bool(args.refresh, false)) return null;
      const kept = s.waitingBrandReports(scope).find((w) => w.kept.subject === query && readBrandPerf(w.kept, competitors, w.kept.choices.competitors));
      if (kept) return keptBrandPerf(kept.kept.id, kept.kept.report, lead);
      const saved = await savedBrandPerf(query, scope, competitors);
      return (
        saved &&
        brandPerfResult(saved.data, {
          headline: `${clean(saved.data.brand, 60)}: Brand Performance · share of voice ${saved.data.sov}% · sentiment ${saved.data.sentiment?.score ?? "—"}/100${savedTag(saved)}`,
          reportId: saved.id,
          lead,
          saved,
          raw: { saved: { id: saved.id, at: saved.at } },
        })
      );
    };

    const wait = (jobId: string) =>
      `Call job_wait with job_id "${jobId}" and kind "brandperf" to wait for it; it keeps running if the wait ends, and is saved in Brand Performance's History.`;

    /** The same analysis, when it's already running or isn't saved yet: joined, never paid for again. No `await` in here. */
    const join = (lead?: string): ToolResult | null => {
      const job = s.joinableBrandPerfJob(opts, scope);
      if (!job) return null;
      if (job.status === "done" && job.report) return keptBrandPerf(job.id, job.report, lead);
      rememberJob(job.id, { kind: "brandperf", scope: scopeOf(ctx), label: domain });
      status(ctx, `Brand Performance of ${brand}: already running`);
      return {
        raw: { jobId: job.id, joined: true, domain, brand, competitors, location: locale.location, language: locale.language },
        summary: {
          headline: `Brand Performance of ${brand} (${domain}) is already running — joined it, not started again`,
          note: [lead ?? "", wait(job.id), "Nothing more was spent: joining it is free. Say so."].filter(Boolean).join(" "),
          link: { href: BRANDPERF_HREF, label: "Open Brand Performance" },
        },
      };
    };

    // Free answers come first, so nobody is asked to pay for what's already running or paid for.
    try {
      const free = (await alreadyPaid()) ?? join();
      if (free) return free;
    } catch {
      return CANT_TELL();
    }

    if (dfs) {
      const { low, high } = brandPerfCalls(competitors.length, ai);
      const refused = await askToSpend(ctx, [
        {
          title: `Brand Performance of ${brand} (${domain})`,
          detail: `${low === high ? low : `${low}–${high}`} DataForSEO calls: AI mentions of ${brand} and ${discover ? "up to 4 competitors found automatically (1 call finds them)" : competitors.join(", ")} on Google AI and ChatGPT, the answers that cite ${domain}, web sentiment and its 18-month trend${ai ? ", and what AI answers say about each competitor" : ""}.${locale.defaulted ? "" : ` Market: ${localeLabel(locale)}.`}`,
          spend: "dataforseo",
        },
        ai && {
          title: `Brand Performance analysis of ${brand} with your AI model`,
          detail: "Three calls to the user's AI model read the AI answers: sentiment, drivers, strengths and weaknesses, how each competitor is seen, and prioritised opportunities.",
          spend: "ai",
        },
      ]);
      if (refused) return refused;
    }

    let jobId: string;
    try {
      // A card can wait for 10 minutes, and the page could have run the same analysis by now. One that
      // finishes during this look isn't in its answer, and can't be joined any more, so look again.
      let before: string;
      do {
        before = s.finishedBrandPerfRuns(query, scope);
        const free = await alreadyPaid("This report was ready before the approval was used, so nothing was started or charged.");
        if (free) return free;
      } while (s.finishedBrandPerfRuns(query, scope) !== before);

      // No `await` from that last check until it has started, so nothing can start or finish in between.
      const joined = join("It started before the approval was used, so the approval wasn't spent.");
      if (joined) return joined;

      // Started outside this call's Stop (kit startDetached): Stop (here or during job_wait) ends the chat's
      // wait, never the analysis — calls already paid for finish and the report is saved, as if the page
      // had started it.
      jobId = startDetached(() => s.startBrandPerfJob(opts, { scope, via: { tag: "AI chat", meta: { via: SAVED_BY_CHAT, conversationId: ctx.conversationId ?? null } } }));
    } catch (err) {
      if ((err as Error)?.message !== NO_ROOM) return CANT_TELL();
      return hint(
        "Brand Performance wasn't started: reports that are already paid for are still waiting to be saved, and there's no room to keep another.",
        BRANDPERF_HREF,
        "Nothing was started or spent. Tell the user to save them on the Brand Performance page first, which is free.",
      );
    }
    rememberJob(jobId, { kind: "brandperf", scope: scopeOf(ctx), label: domain });
    status(ctx, `Brand Performance of ${brand}: started`);
    return {
      raw: { jobId, domain, brand, competitors, location: locale.location, language: locale.language, ...(dfs ? {} : { demo: true }) },
      summary: {
        headline: `Brand Performance of ${brand} (${domain}) started — it takes a few minutes`,
        note: [
          wait(jobId),
          "brand_performance_report reads the saved report again later, free.",
          discover ? "Competitors are found automatically (the brands ChatGPT names alongside this one)." : "",
          dropped.length ? `Only 4 competitors fit (the page's limit): left out ${dropped.join(", ")}.` : "",
          dfs && !ai ? "No AI model is set up: the report will have share of voice and web sentiment, but no drivers, strengths, weaknesses or opportunities." : "",
        ]
          .filter(Boolean)
          .join(" "),
        link: { href: BRANDPERF_HREF, label: "Open Brand Performance" },
      },
    };
  },
);

const brandPerformanceReportTool = define(
  "brand_performance_report",
  { type: "object", properties: {} },
  async (_args, ctx) => {
    const domain = propertyDomain(ctx);
    if (!domain) return hint("Brand Performance reports are kept per property: pick one in the header first.", BRANDPERF_HREF);
    const s = services();
    const brain = brainScopeOf(scopeOf(ctx));
    try {
      // Only this Brain's reports, newest first. If they can't be read, that doesn't mean there are none.
      const kept = s.waitingBrandReports(brain).find((w) => w.kept.report.domain === domain && readBrandPerf(w.kept));
      const saved = (await s.savedBrandReportsOfSite(domain, brain, 5)).find((row) => readBrandPerf(row));
      if (kept && (!saved || Date.parse(saved.savedAt) < kept.kept.finishedAt)) return keptBrandPerf(kept.kept.id, kept.kept.report);
      if (saved) {
        const { report } = saved;
        const date = shortDate(saved.savedAt);
        const byChat = saved.meta?.via === SAVED_BY_CHAT;
        return brandPerfResult(report, {
          headline: `${clean(report.brand, 60)}: Brand Performance · share of voice ${report.sov}% (#${report.sovRank} of ${report.competitors.length}) · sentiment ${report.sentiment?.score ?? "—"}/100 · saved on ${date} (no credits used)`,
          reportId: saved.id,
          lead:
            `SAVED REPORT — read free from the Brand Performance History: saved on ${date}${byChat ? " by AI chat" : " on the page"}, no credits used. ` +
            `Tell the user it is from ${date}; brand_performance_start runs a new one (asked first) if they want it fresh.`,
          raw: { saved: { id: saved.id, at: saved.savedAt } },
        });
      }
    } catch {
      return CANT_TELL();
    }
    return hint(
      `No Brand Performance report is saved for ${domain} yet.`,
      BRANDPERF_HREF,
      "Nothing was spent. brand_performance_start runs one (it asks before spending DataForSEO credits).",
    );
  },
);

export const geoxTools: ToolDefinition[] = [aiVisibilityCompareTool, aiResponsesTool, brandPerformanceStartTool, brandPerformanceReportTool];
