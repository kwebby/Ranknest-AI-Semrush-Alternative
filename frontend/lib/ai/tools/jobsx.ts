/**
 * The "jobsx" tool family — Start the jobs job_wait follows: internal links, knowledge base sync, llms.txt saved files. Catalog entries: ./meta/jobsx.ts; services: ./svc/jobsx.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 * job_wait already followed knowledge-base syncs and internal-links crawls (both carry their
 * property, so job_wait finds them by the chat's Brain), but nothing in chat started one. These do,
 * for the chat's own property only (ctx, never an argument):
 *  - kb_sync is the one bulk embedding spend: every new or changed page is embedded on the user's
 *    OpenAI/OpenRouter key, so it asks first (spend "embeddings") with a page estimate, every time.
 *    Without a key (a ChatGPT or Claude plan user) it spends nothing and asks nothing: the pages
 *    are indexed for keyword search only (refusing would leave the knowledge base
 *    empty). With a key it also gives vectors to the passages indexed without one.
 *    URLs and sitemaps the model adds pass offLimits (no local or private address, nothing shaped
 *    to carry data out) before any card. A sync already running is joined, never doubled.
 *  - internal_links_start crawls the user's own site and spends nothing: no card. A running
 *    analysis of the property is joined instead of crawling it twice.
 *  - llms_refresh re-runs a saved llms.txt with its saved settings through the page's own job, so
 *    job_wait can pick it up; it asks only when those settings write AI summaries.
 *  - llms_schedule changes a standing setting, so the user approves it on a card. A file whose
 *    settings use the AI model is never scheduled from chat: an unattended run may only do free work.
 * The llms tools see only the files filed in this chat's Brain (the history row's scope, as
 * llms_read does): another property's file answers as one that does not exist.
 *
 * Server-only.
 */

import { normalizeDomain } from "@/lib/audit/domain";
import { brainScopeOf } from "@/lib/brain/scope";
import { checkPublicUrl } from "@/lib/http/publicUrl";
import type { IlSource } from "@/lib/internal-links/types";
import type { KbSyncJob } from "@/lib/kb/types";
import { llmsBrandSite } from "@/lib/llms/site";
import { llmsScope, type LlmsSavedSummary } from "@/lib/llms/store";
import type { LlmsJobInput } from "@/lib/llms/types";
import { notPublicSite } from "./audit";
import { MAX_WAIT_MS, waitForJob } from "./jobs";
import {
  asData,
  askApproval,
  askToSpend,
  bool,
  clean,
  define,
  fitLines,
  hint,
  int,
  isOwnProperty,
  isToolResult,
  list,
  num,
  offLimits,
  offLimitsHost,
  pickEnum,
  plural,
  rememberJob,
  scopeOf,
  shortDate,
  startDetached,
  status,
  str,
} from "./kit";
import { services } from "./services";
import type { ToolContext, ToolDefinition, ToolParameterSchema, ToolResult } from "./types";

const KB_HREF = "/kb";
const IL_HREF = "/seo/internal-links";
const LLMS_HREF = "/ai/llms-txt";
/** Settings → API keys & models: the OpenAI and OpenRouter keys embeddings use. */
const KEYS_HREF = "/settings/keys";

/** "kelmio.example" for "sc-domain:kelmio.example" or "https://kelmio.example/". */
const siteName = (property: string): string => clean(brainScopeOf(property) || property, 80);

const minutesAgo = (since: number): string => {
  const m = Math.max(0, Math.round((services().now() - since) / 60_000));
  return m < 1 ? "under a minute ago" : `${plural(m, "minute")} ago`;
};

/* ───────────────────────────── the knowledge base ───────────────────────────── */

/** Pages a sync reads when nothing caps it (lib/kb/sync), and the route's own ceiling. */
const KB_DEFAULT_PAGES = 500;
const KB_MAX_PAGES = 20_000;
/** URLs and sitemaps one call adds: a list the model types, not a file import. */
const MAX_ADD_URLS = 200;
const MAX_ADD_SITEMAPS = 20;

/**
 * The website knowledge base this chat syncs and reads: its own property's (an X Master chat's
 * namespace is its profile index, which X Master builds), resolved the way the /api/kb routes do.
 */
async function kbOf(ctx: ToolContext): Promise<{ property: string; name: string } | ToolResult> {
  const s = services();
  const ns = String(ctx.kbNamespace || ctx.siteUrl || "").trim();
  if (!ns) return hint("No property selected — pick a site in the header to work on its knowledge base.", "/properties");
  if (s.kbIsNotSiteKb(ns)) {
    return hint(
      "This chat's knowledge base is X Master's index of its profile, which X Master builds from the profile's posts and files; kb_sync and kb_status work on a website's knowledge base.",
      "/ai/x-master",
    );
  }
  const property = await s.kbPropertyFor(ns).catch(() => null);
  if (!property) return hint(`${siteName(ns)} is not a connected property, so it has no knowledge base here.`, "/properties");
  return { property, name: siteName(property) };
}

/** A failed sync's reason in plain words: an HTTP status at most, never a provider's error text (it can echo part of a key). */
function syncError(error: string | undefined): string {
  const raw = String(error ?? "");
  const code = /embeddings (?:API answered HTTP )?(\d{3})/.exec(raw)?.[1];
  if (code) return `the embeddings API answered HTTP ${code}${code === "401" ? " (the key was refused)" : ""}`;
  const plain = raw.replace(/\b(sk|rk|or)-[A-Za-z0-9_-]{6,}/g, "[key]");
  return /^[\w .,:;'()/-]{1,160}$/.test(plain) ? clean(plain, 160) : "an error";
}

/** The newest sync of `property` this session, as one line for the model. */
function syncLine(job: KbSyncJob): string {
  if (job.status === "running") {
    return `A sync is running now (started ${minutesAgo(job.startedAt)}): ${clean(job.phase, 80)}${job.total ? ` — ${int(job.done)} of ${int(job.total)}` : ""}. jobId "${job.id}"; job_wait with kind "kb" follows it.`;
  }
  if (job.status === "error") {
    return `The last sync since the app started failed (${minutesAgo(job.finishedAt ?? job.startedAt)}): ${syncError(job.error)}. Pages indexed before were kept.`;
  }
  const r = job.result;
  if (!r) return `The last sync since the app started finished ${minutesAgo(job.finishedAt ?? job.startedAt)}.`;
  const nothingNew = r.fetched > 0 && r.added + r.updated === 0 && r.skipped >= r.fetched;
  return [
    `The last sync since the app started finished ${minutesAgo(job.finishedAt ?? job.startedAt)}: ${plural(r.discovered, "URL")} found · ${plural(r.fetched, "page")} read · ${int(r.added)} added · ${int(r.updated)} updated · ${int(r.skipped)} skipped (unchanged, or could not be read or embedded) · ${int(r.removed)} removed · took ${Math.max(1, Math.round(r.tookMs / 1000))} s.`,
    ...(r.search === "keyword" && !r.embedError ? ["It indexed for keyword search only (no embeddings key)."] : []),
    ...(r.embedError ? [`The embeddings key was refused (${syncError(r.embedError)}): ${plural(r.keywordOnly ?? 0, "passage")} indexed for keyword search only.`] : []),
    ...(nothingNew ? ["Nothing new was indexed: every page read was unchanged, or could not be read or embedded (a missing or refused embeddings key looks like this)."] : []),
  ].join("\n");
}

const kbSyncParams: ToolParameterSchema = {
  type: "object",
  properties: {
    add_urls: { type: "array", items: { type: "string" }, description: `Pages to add, full http(s) URLs (at most ${MAX_ADD_URLS}). Any site's pages may be added.` },
    add_sitemaps: { type: "array", items: { type: "string" }, description: `Sitemaps to read pages from, full URLs (at most ${MAX_ADD_SITEMAPS}; sitemap indexes are followed).` },
    only_these_urls: {
      type: "boolean",
      description: "Read only add_urls and add_sitemaps: no sitemap or Search Console discovery, and nothing already indexed is removed. Default false (the whole site; pages no longer found are removed).",
    },
    force: { type: "boolean", description: "Re-embed every page read even when it has not changed (costs more). Default false." },
    max_pages: { type: "number", description: `Pages to read at most (default ${KB_DEFAULT_PAGES}, up to ${KB_MAX_PAGES}).` },
  },
};

const kbSyncTool = define("kb_sync", kbSyncParams, async (args, ctx) => {
  const kb = await kbOf(ctx);
  if (isToolResult(kb)) return kb;
  const { property, name } = kb;
  const s = services();
  const scope = scopeOf(ctx);

  const urls = [...new Set(list(args.add_urls ?? args.addUrls ?? args.urls, MAX_ADD_URLS + 1))];
  const sitemaps = [...new Set(list(args.add_sitemaps ?? args.addSitemaps ?? args.sitemaps, MAX_ADD_SITEMAPS + 1))];
  if (urls.length > MAX_ADD_URLS || sitemaps.length > MAX_ADD_SITEMAPS) {
    return hint(
      `Not started: one sync from chat adds at most ${MAX_ADD_URLS} URLs and ${MAX_ADD_SITEMAPS} sitemaps.`,
      KB_HREF,
      "Nothing was started or spent. Add fewer, or the user imports a longer list from a CSV or TXT file in Knowledge Base → Add sources.",
    );
  }
  for (const target of [...urls, ...sitemaps]) {
    if (!/^https?:\/\/[^\s]+$/i.test(target)) return hint(`Not started: “${clean(target, 80)}” is not a full URL starting with http(s)://.`, KB_HREF, "Nothing was started or spent.");
    // Before any card: a page, a search result or the knowledge base itself must not aim the
    // server at this machine or the user's network, or name an address shaped to carry data.
    const refused = offLimits(target, ctx, KB_HREF);
    if (refused) return refused;
  }
  const onlyThese = bool(args.only_these_urls ?? args.onlyTheseUrls ?? args.sources_only, false);
  if (onlyThese && !urls.length && !sitemaps.length) {
    return hint("Which pages? With only_these_urls, pass add_urls or add_sitemaps — or leave it off to sync the whole site.", KB_HREF);
  }
  const force = bool(args.force, false);
  const maxPages = num(args.max_pages ?? args.maxPages ?? args.max, KB_DEFAULT_PAGES, 1, KB_MAX_PAGES);
  const asked = urls.length > 0 || sitemaps.length > 0 || onlyThese || force || args.max_pages != null || args.maxPages != null;

  // One sync per property at a time: a running one is joined, and nothing new is spent.
  const joined = (job: KbSyncJob): ToolResult => {
    rememberJob(job.id, { kind: "kb", scope, label: name });
    status(ctx, `Already syncing the knowledge base of ${name}`);
    return {
      raw: { jobId: job.id, property, reused: true },
      summary: {
        headline: `A knowledge-base sync of ${name} is already running — joined it, not started again`,
        note: [
          `jobId "${job.id}" (started ${minutesAgo(job.startedAt)}; ${clean(job.phase, 80)}${job.total ? `, ${int(job.done)} of ${int(job.total)}` : ""}). Call job_wait with this job_id and kind "kb" to wait for it. Nothing extra is spent.`,
          ...(asked ? ["The pages and settings asked for were not applied: this is the sync already running. Once it finishes, kb_sync can run again with them (it asks first)."] : []),
        ].join(" "),
        link: { href: KB_HREF, label: "Open the Knowledge Base" },
      },
    };
  };
  const running = () => {
    const job = s.kbLatestSync(property);
    return job?.status === "running" ? job : null;
  };
  const already = running();
  if (already) return joined(already);

  if (!(await s.kbDbReady().catch(() => false))) {
    return hint("Not started: the app's database is not running, so nothing can be indexed.", "/settings/system", "Nothing was started or spent.");
  }
  const keyed = await s.embeddingsConfigured().catch(() => false);

  // The card's estimate: what is read, what is embedded, what is kept or removed.
  const stats = await s.kbStats(property).catch(() => null);
  const have = stats?.pages ?? 0;
  const given = [urls.length ? plural(urls.length, "URL") : "", sitemaps.length ? plural(sitemaps.length, "sitemap") : ""].filter(Boolean).join(" and ");
  const reads = onlyThese
    ? `Reads only the ${given} given (up to ${plural(maxPages, "page")})`
    : `Reads up to ${plural(maxPages, "page")} of ${name} from its sitemaps and Search Console${given ? `, plus the ${given} given` : ""}`;
  // A list of URLs alone is at most that many pages; a sitemap can name up to the cap.
  const most = onlyThese && !sitemaps.length ? Math.min(maxPages, urls.length) : maxPages;
  const embeds = force
    ? `embeds every page it reads again, changed or not — at most ${plural(most, "page")}`
    : have
      ? `embeds each new or changed page, skipping unchanged ones — at most ${plural(most, "page")}`
      : `embeds each page — at most ${plural(most, "page")}`;
  const holds = have ? `The knowledge base holds ${plural(have, "page")} now; ${onlyThese ? "they are kept" : "pages no longer found on the site are removed"}.` : "The knowledge base is empty now.";
  const shown = [...urls, ...sitemaps].slice(0, 3).map((u) => clean(u, 90));
  const more = urls.length + sitemaps.length - shown.length;
  const adds = shown.length ? ` Adds: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}.` : "";
  const bare = stats?.unembedded ?? 0;
  const backfill = bare ? ` It also embeds the ${plural(bare, "passage")} indexed for keyword search only.` : "";
  const detail = `${reads}, and ${embeds}.${backfill} ${holds}${adds}`;
  // No key: nothing is embedded, so nothing is spent and there is nothing to ask.
  if (keyed) {
    const no = await askToSpend(ctx, [
      {
        title: `${force ? "Re-embed" : "Sync"} the knowledge base of ${name}`,
        detail: detail.length > 600 ? `${detail.slice(0, 599)}…` : detail,
        spend: "embeddings",
      },
    ]);
    if (no) return no;
  }

  // Asking took time: someone may have started a sync meanwhile. Join it rather than embed twice.
  const meanwhile = running();
  if (meanwhile) return joined(meanwhile);

  // Outside this call's Stop: Stop ends the chat's wait, never the sync or its embedding calls (kit startDetached).
  const jobId = startDetached(() =>
    s.kbStartSync(property, {
      force,
      max: maxPages,
      extraUrls: urls,
      sitemaps,
      sourcesOnly: onlyThese,
      // Asked for above (with a key): the passages indexed without one get vectors too.
      backfill: keyed,
    }),
  );
  rememberJob(jobId, { kind: "kb", scope, label: name });
  status(ctx, `Started the knowledge-base sync of ${name}`);
  return {
    raw: { jobId, property, reused: false, maxPages, force, sourcesOnly: onlyThese, addedUrls: urls.length, addedSitemaps: sitemaps.length },
    summary: {
      headline: `Started the knowledge-base sync of ${name} (up to ${plural(maxPages, "page")})`,
      note: fitLines([
        `jobId "${jobId}". Call job_wait with this job_id and kind "kb" to wait for it; kb_status shows the outcome too.`,
        onlyThese
          ? `It reads only the ${given} given and keeps every page already indexed.`
          : `It reads the site's sitemaps and Search Console pages${given ? ` plus the ${given} given` : ""}; pages no longer found are removed.`,
        keyed
          ? force
            ? "force: every page read is embedded again."
            : "Unchanged pages are skipped, not embedded again."
          : "No embeddings key is set, so nothing is spent: the pages are indexed for keyword search only (knowledge-base search still works, by matching words). An OpenAI or OpenRouter key in Settings → API keys & models adds meaning-based search on a later sync.",
      ]),
      link: { href: KB_HREF, label: "Open the Knowledge Base" },
    },
  };
});

const kbStatusTool = define("kb_status", { type: "object", properties: {} }, async (_args, ctx) => {
  const kb = await kbOf(ctx);
  if (isToolResult(kb)) return kb;
  const { property, name } = kb;
  const s = services();
  const [stats, db, keyed] = await Promise.all([
    s.kbStats(property).catch(() => null),
    s.kbDbReady().catch(() => false),
    s.embeddingsConfigured().catch(() => false),
  ]);
  const last = s.kbLatestSync(property);
  const pages = stats?.pages ?? 0;
  const lines = [
    pages
      ? `${plural(pages, "page")} · ${plural(stats?.chunks ?? 0, "passage")} · ${int(stats?.tokens ?? 0)} tokens indexed${stats?.lastSync ? `; a page was last indexed ${shortDate(stats.lastSync)}` : ""}.`
      : "Nothing is indexed yet, so search_knowledge_base finds nothing.",
    db ? "" : "The app's database is not running, so nothing can be indexed or searched (Settings → System status).",
    keyed
      ? `Embeddings key: set (OpenAI or OpenRouter).${(stats?.unembedded ?? 0) > 0 ? ` ${plural(stats?.unembedded ?? 0, "passage")} were indexed without one (keyword search only); kb_sync embeds them (it asks first).` : ""}`
      : "Embeddings key: not set — keyword search only: syncing and searching work by matching words. An OpenAI or OpenRouter API key (Settings → API keys & models) adds meaning-based search.",
    last ? syncLine(last) : "No sync has run since the app started (syncs before a restart are not kept).",
    last?.status === "running"
      ? ""
      : keyed
        ? "kb_sync syncs it (it asks first: it embeds pages on the user's key)."
        : "kb_sync syncs it (nothing is spent without a key; it indexes for keyword search).",
  ].filter(Boolean);
  return {
    summary: {
      headline: pages
        ? `Knowledge base of ${name}: ${plural(pages, "page")} · ${plural(stats?.chunks ?? 0, "passage")}${stats?.lastSync ? ` · last indexed ${shortDate(stats.lastSync)}` : ""}${last?.status === "running" ? " · syncing now" : ""}`
        : `The knowledge base of ${name} is empty${last?.status === "running" ? " · syncing now" : ""}`,
      metrics: [
        { label: "pages", value: int(pages) },
        { label: "passages", value: int(stats?.chunks ?? 0) },
        { label: "tokens", value: int(stats?.tokens ?? 0) },
        { label: "embeddings key", value: keyed ? "set" : "not set" },
      ],
      note: fitLines(lines),
      link: { href: keyed ? KB_HREF : KEYS_HREF, label: keyed ? "Open the Knowledge Base" : "Open API keys & models" },
    },
  };
});

/* ───────────────────────────── internal links ───────────────────────────── */

const IL_SOURCES: readonly IlSource[] = ["gsc", "sitemap", "kb"];

const IL_SOURCE_WORDS: Record<IlSource, string> = {
  gsc: "Search Console's indexed pages",
  sitemap: "the site's sitemap",
  kb: "the Knowledge Base's pages",
};

const ilParams: ToolParameterSchema = {
  type: "object",
  properties: {
    source: {
      type: "string",
      enum: IL_SOURCES,
      description: "Where the page list comes from: gsc (the pages Search Console reports as indexed; default), sitemap (the site's sitemap.xml) or kb (pages already in the Knowledge Base).",
    },
  },
};

const internalLinksStartTool = define("internal_links_start", ilParams, async (args, ctx) => {
  if (!ctx.siteUrl) return hint("No property selected — pick a site in the header to analyse its internal links.", "/properties");
  const property = ctx.siteUrl;
  const name = siteName(property);
  const s = services();
  const scope = scopeOf(ctx);
  const source = pickEnum(args.source, IL_SOURCES, "gsc");

  // One analysis per site at a time: a running one is joined, never crawled twice.
  const running = s.ilFindRunning(property);
  if (running) {
    rememberJob(running.id, { kind: "internal_links", scope, label: name });
    status(ctx, `Already analysing the internal links of ${name}`);
    const other = running.source && running.source !== source;
    return {
      raw: { jobId: running.id, property, source: running.source ?? null, reused: true },
      summary: {
        headline: `An internal-links analysis of ${name} is already running — joined it, not started again`,
        note: [
          `jobId "${running.id}" (started ${minutesAgo(running.startedAt)}; ${clean(running.phase, 80)}${running.total ? `, ${int(running.done)} of ${int(running.total)}` : ""}). Call job_wait with this job_id and kind "internal_links" to wait for it, then internal_links with the same job_id reads the result.`,
          other ? `It reads ${IL_SOURCE_WORDS[running.source!]}, not ${IL_SOURCE_WORDS[source]} as asked; once it finishes, internal_links_start can run again with source ${source}.` : "",
        ].filter(Boolean).join(" "),
        link: { href: IL_HREF, label: "Open Internal Links" },
      },
    };
  }

  // The Knowledge Base source has nothing to crawl until the knowledge base holds pages.
  if (source === "kb") {
    const stats = await s.kbStats(property).catch(() => null);
    if (stats && !stats.pages) {
      return hint(
        `Not started: the Knowledge Base of ${name} is empty, so source kb has no pages to analyse.`,
        IL_HREF,
        "Nothing was started. Use source gsc or sitemap, or fill the knowledge base first with kb_sync (it asks first: it embeds pages on the user's key).",
      );
    }
  }

  // Outside this call's Stop, like every job a tool starts (kit startDetached).
  const jobId = startDetached(() => s.ilStartAnalysis(property, source));
  rememberJob(jobId, { kind: "internal_links", scope, label: name });
  status(ctx, `Started the internal-links analysis of ${name}`);
  return {
    raw: { jobId, property, source, reused: false },
    summary: {
      headline: `Started an internal-links analysis of ${name} from ${IL_SOURCE_WORDS[source]}`,
      note: fitLines([
        `jobId "${jobId}". Call job_wait with this job_id and kind "internal_links" to wait for it (it crawls every page, which takes minutes); then internal_links with the same job_id reads the orphans, weak pages and link suggestions.`,
        "Free: it crawls the user's own site, nothing is spent. job_wait says whether the result was saved on the Internal Links page.",
      ]),
      link: { href: IL_HREF, label: "Open Internal Links" },
    },
  };
});

/* ───────────────────────────── saved llms.txt files ───────────────────────────── */

/**
 * The saved llms.txt files of this chat's Brain, one per domain (its newest run, the card the
 * llms.txt page shows and the row a schedule change edits), this property's own site first. A
 * domain whose newest run is filed in another Brain is not this chat's to list or change.
 */
async function savedHere(ctx: ToolContext): Promise<LlmsSavedSummary[]> {
  const s = services();
  const [cards, rows] = await Promise.all([s.llmsListSaved().catch(() => []), s.docsLlmsInScope(scopeOf(ctx)).catch(() => [])]);
  const mine = new Set(rows.map((r) => r.id));
  const own = normalizeDomain(ctx.siteUrl || ctx.property || "");
  const isOwn = (c: LlmsSavedSummary) => (own && normalizeDomain(c.domain) === own ? 1 : 0);
  return cards.filter((c) => mine.has(c.id)).sort((a, b) => isOwn(b) - isOwn(a));
}

/** Where a saved file's page list came from: as a column, and as "reads … again from". */
const SOURCE_WORDS: Record<string, string> = { gsc: "Search Console", sitemap: "sitemap", crawl: "crawl" };
const FROM_WORDS: Record<string, string> = { gsc: "Search Console", sitemap: "its sitemap", crawl: "a crawl of the site" };

/** One saved file as a line the model reads (inside a data block: names come from the site). */
const savedLine = (c: LlmsSavedSummary): string =>
  `- ${clean(c.domain, 80)} — “${clean(c.siteName, 80)}” · ${plural(c.pages, "page")} listed of ${plural(c.totalUrls, "URL")} found · source ${SOURCE_WORDS[c.source] ?? clean(c.source, 12)} · AI summaries ${c.aiEnhanced ? "yes" : "no"} · daily refresh ${c.schedule.daily ? `on${c.schedule.lastRunAt ? ` (last run ${shortDate(c.schedule.lastRunAt)})` : ""}` : "off"} · saved ${shortDate(c.savedAt)} · ${plural(c.runs, "saved run")} · id ${clean(c.id, 60)}`;

/** The file a call names (by id, else by domain, else this property's own), or the answer that it is not here. */
async function findSaved(args: Record<string, unknown>, ctx: ToolContext): Promise<LlmsSavedSummary | ToolResult> {
  const s = services();
  const all = await savedHere(ctx);
  const id = str(args.id);
  let card: LlmsSavedSummary | undefined;
  let asked = "";
  if (id) {
    asked = `run “${clean(id, 60)}”`;
    if (/^[A-Za-z0-9_.:-]{1,200}$/.test(id)) {
      card = all.find((c) => c.id === id);
      if (!card) {
        // An older run's id names its domain: that file's newest run, when it is filed here.
        const entry = await s.getLlmsEntry(id).catch(() => null);
        if (entry && entry.scope === scopeOf(ctx)) card = all.find((c) => normalizeDomain(c.domain) === normalizeDomain(entry.record.doc.domain));
      }
    }
  } else {
    const domain = normalizeDomain(str(args.domain, args.site) || ctx.siteUrl || ctx.property || "");
    if (!domain) return hint("Which site's llms.txt? Pass its domain or id (llms_list lists them).", LLMS_HREF);
    asked = `for ${clean(domain, 80)}`;
    card = all.find((c) => normalizeDomain(c.domain) === domain);
  }
  if (card) return card;
  return hint(
    `No saved llms.txt ${asked} in this property's files.`,
    LLMS_HREF,
    all.length
      ? `Only this property's saved files can be used here.\n${asData("LLMS.TXT FILES SAVED FOR THIS PROPERTY", all.slice(0, 20).map((c) => `- ${clean(c.domain, 80)} (id ${clean(c.id, 60)})`).join("\n"), 1500)}`
      : "This property has no saved llms.txt yet; llms_txt_generate builds one (it asks before using the AI model).",
  );
}

const llmsListTool = define("llms_list", { type: "object", properties: {} }, async (_args, ctx) => {
  const all = await savedHere(ctx);
  if (!all.length) {
    return hint("This property has no saved llms.txt yet.", LLMS_HREF, "llms_txt_generate builds one (it asks before using the AI model).");
  }
  const own = normalizeDomain(ctx.siteUrl || ctx.property || "");
  const ownFirst = !!own && normalizeDomain(all[0].domain) === own;
  return {
    summary: {
      headline: `${plural(all.length, "saved llms.txt file")} for this property${ownFirst ? `, ${clean(all[0].domain, 60)} first` : ""}`,
      table: {
        columns: ["Domain", "Pages", "Source", "AI", "Daily", "Saved"],
        rows: all.slice(0, 8).map((c) => [clean(c.domain, 60), c.pages, SOURCE_WORDS[c.source] ?? clean(c.source, 12), c.aiEnhanced ? "yes" : "no", c.schedule.daily ? "on" : "off", shortDate(c.savedAt)]),
      },
      note: `llms_read reads one; llms_refresh re-syncs one with its saved settings (asks first when they write AI summaries); llms_schedule turns its daily refresh on or off (approved on a card).\n${asData("SAVED LLMS.TXT FILES", all.map(savedLine).join("\n"), 2600)}`,
      link: { href: LLMS_HREF, label: "Open llms.txt" },
    },
  };
});

const llmsTargetParams = {
  domain: { type: "string" as const, description: "The site the saved llms.txt is for. Default: this chat's property." },
  id: { type: "string" as const, description: "Or a saved run's id (llms_list gives them)." },
};

/** What a saved file's settings do, for a card and a result. */
const settingsLine = (input: LlmsJobInput): string =>
  `${SOURCE_WORDS[input.source] ?? clean(input.source, 12)}${input.source === "sitemap" && input.sitemapUrl ? ` (${clean(input.sitemapUrl, 90)})` : ""} · up to ${plural(input.maxPages, "page")} · AI summaries ${input.useAi ? `yes${input.aiModel ? ` (${clean(input.aiModel, 40)})` : ""}` : "no"}`;

const llmsRefreshTool = define("llms_refresh", { type: "object", properties: llmsTargetParams }, async (args, ctx) => {
  const s = services();
  const found = await findSaved(args, ctx);
  if (isToolResult(found)) return found;
  const scope = scopeOf(ctx);
  const entry = await s.getLlmsEntry(found.id).catch(() => null);
  const input = entry?.record.input;
  const domain = clean(found.domain, 80);
  if (!entry || entry.scope !== scope || !input?.domain) {
    return hint(`The saved llms.txt for ${domain} keeps no settings to re-sync with.`, LLMS_HREF, "Build it again with llms_txt_generate (it asks before using the AI model).");
  }
  // The saved settings were the user's own choice; still, chat never re-reads a local or private
  // address unless it is this chat's own property. Such a file is re-synced from its page.
  const local = offLimitsHost(input.domain, ctx) ?? (input.sitemapUrl ? offLimitsHost(input.sitemapUrl, ctx) : null);
  if (local) {
    return hint(
      `Not re-synced: ${local} is a local or private address, and AI chat only re-reads public sites (or this chat's own property).`,
      LLMS_HREF,
      "Nothing was started. The user can re-sync it with the Sync button on the llms.txt page.",
    );
  }
  // A file saved as the user's own site may be read wherever it lives; from another chat it must
  // still be public.
  if (input.trustTarget && !isOwnProperty(input.domain, ctx) && !(await checkPublicUrl(`https://${normalizeDomain(input.domain)}/`))) {
    return notPublicSite(input.domain, LLMS_HREF);
  }

  const refused = await askToSpend(
    ctx,
    [
      input.useAi && {
        title: `Re-sync llms.txt for ${domain} with AI summaries`,
        detail: `Reads up to ${plural(input.maxPages, "page")} again from ${FROM_WORDS[input.source] ?? "the site"} (free), then your AI model${input.aiModel ? ` (${clean(input.aiModel, 40)})` : ""} rewrites the site summary (a few completions), as its saved settings say. A new run is saved; the daily refresh setting stays as it is.`,
        spend: "ai",
      },
    ],
    { alternative: "llms_txt_generate with use_ai false builds it from the pages' own titles and descriptions and spends nothing (that becomes its saved settings)." },
  );
  if (refused) return refused;

  // The page's Sync: the same generation and save, as a job job_wait can follow; the new run stays
  // in the Brain the file lives in.
  // Outside this call's Stop: Stop ends the wait below, never the re-sync (kit startDetached).
  // An AI summary is in the Brand Voice of the chat's own site, when that's the site the file was built for.
  const own = ctx.siteUrl && (!input.siteUrl || input.siteUrl === ctx.siteUrl) ? ctx.siteUrl : null;
  const settings = input.useAi ? { ...input, brandSite: llmsBrandSite({ ...input, brandSite: own }) } : input;
  const jobId = startDetached(() => s.startLlmsJob(settings, llmsScope(input, entry.scope)));
  rememberJob(jobId, { kind: "llms", scope, label: domain });
  status(ctx, `Re-syncing llms.txt for ${domain}`);
  return waitForJob("llms", jobId, ctx, MAX_WAIT_MS);
});

const llmsScheduleTool = define(
  "llms_schedule",
  {
    type: "object",
    properties: {
      ...llmsTargetParams,
      daily: { type: "boolean", description: "true turns the daily refresh on, false turns it off." },
    },
    required: ["daily"],
  },
  async (args, ctx) => {
    const s = services();
    if (typeof args.daily !== "boolean" && args.daily !== "true" && args.daily !== "false") return hint("On or off? Pass daily true or false.", LLMS_HREF);
    const daily = bool(args.daily, false);
    const found = await findSaved(args, ctx);
    if (isToolResult(found)) return found;
    const domain = clean(found.domain, 80);
    const link = { href: LLMS_HREF, label: "Open llms.txt" };
    if (found.schedule.daily === daily) {
      return {
        summary: {
          headline: `The daily refresh of llms.txt for ${domain} is already ${daily ? "on" : "off"}`,
          note: daily ? "Nothing changed. It runs only while the app is open." : "Nothing changed.",
          link,
        },
      };
    }
    const entry = await s.getLlmsEntry(found.id).catch(() => null);
    const input = entry?.record.input;
    if (daily && !input) {
      return hint(`The saved llms.txt for ${domain} keeps no settings to refresh with.`, LLMS_HREF, "Build it again with llms_txt_generate, then turn the daily refresh on.");
    }
    // A scheduled run asks nobody, so it may only do free work.
    if (daily && input?.useAi) {
      return hint(
        `Not turned on: the saved settings of llms.txt for ${domain} write AI summaries, so every daily refresh would use the user's AI model with nobody asked — AI chat schedules only work that spends nothing.`,
        LLMS_HREF,
        "Nothing changed. To schedule it free, build it again without AI summaries (llms_txt_generate with use_ai false), then turn the daily refresh on. The user can still turn it on themselves on the llms.txt page.",
      );
    }
    const answer = await askApproval(ctx, {
      title: `Turn ${daily ? "on" : "off"} the daily refresh of llms.txt for ${domain}`,
      detail: daily
        ? "It re-reads the site once a day with the file's saved settings and saves a new run. It runs only while RanknestAI is open: at launch it catches up a refresh that came due, then checks every hour."
        : "The file stays as it is and is no longer re-read every day.",
      preview: {
        title: `llms.txt — ${domain}`,
        markdown: [
          `Daily refresh: ${daily ? "off → **on**" : "on → **off**"}`,
          ...(input ? [`Saved settings: ${settingsLine(input)}`] : []),
          `Last saved: ${shortDate(found.savedAt)}`,
        ].join("\n\n"),
      },
      approveLabel: daily ? "Turn on" : "Turn off",
      allowRevise: false,
    });
    if (isToolResult(answer)) return answer;
    const ok = await s.llmsSetSchedule(found.domain, daily).catch(() => false);
    if (!ok) return hint(`The daily refresh of llms.txt for ${domain} could not be changed: the saved file was not found, or the app's database did not answer.`, LLMS_HREF);
    if (daily) {
      try {
        s.llmsEnsureScheduler();
      } catch {
        // the route arms it on the next visit to the llms.txt page too
      }
    }
    return {
      raw: { id: found.id, domain: found.domain, daily },
      summary: {
        headline: `Daily refresh of llms.txt for ${domain} turned ${daily ? "on" : "off"}`,
        note: daily
          ? "It re-reads the site once a day with the saved settings (free: no AI summaries) and saves a new run. It runs only while the app is open — say so to the user."
          : "The file stays as it is; it is no longer refreshed every day.",
        link,
      },
    };
  },
);

export const jobsxTools: ToolDefinition[] = [kbSyncTool, kbStatusTool, internalLinksStartTool, llmsListTool, llmsRefreshTool, llmsScheduleTool];
