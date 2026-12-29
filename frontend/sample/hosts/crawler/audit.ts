/** Whole-site crawls for the audit and llms.txt, done the way the real crawler does them (crawler/crawler.py, jobs.py and sitecheck.py). */
import { randomUUID } from "node:crypto";
import { runChecks, type Check } from "./checks";
import { mainText } from "@/lib/html/page";
import { rendered, snapshot, type Fetched, type Snapshot } from "./html";
import { file, keptFromUs, notText, open, refused, rulesOf } from "./read";
import { OUR_AGENT } from "@/lib/http/agent";
import type { LeftOut } from "@/lib/audit/types";

export interface AuditRequest {
  domain: string; seeds: string[]; max_pages: number; max_depth: number; concurrency: number; delay_ms: number; user_agent?: string;
  include_subdomains: boolean; include_patterns: string[]; exclude_patterns: string[]; snippets: Check[];
  /** Each page's main text too. Only llms.txt asks for it. */
  excerpt: boolean;
  /** False when the user switched "Respect robots.txt" off. A site that names our crawler is obeyed either way. */
  respect_robots: boolean;
}
interface Job { id: string; status: "running" | "done" | "error"; done: number; total: number; error: string | null; pages: Snapshot[] | null; site: object | null; robots: Partial<LeftOut> }

/** Kept outside the module, so reloading this file doesn't lose a crawl. Like the real crawler, a restart does. */
const jobs = (): Map<string, Job> => ((globalThis as { __rnSampleCrawls?: Map<string, Job> }).__rnSampleCrawls ??= new Map());
const KEEP = 30;

const key = (u: string): string => { try { const p = new URL(u); return `${p.protocol}//${p.host}${p.pathname}`.replace(/\/+$/, "").toLowerCase(); } catch { return u.replace(/\/+$/, "").toLowerCase(); } };
/** The user's own patterns. One that isn't valid is skipped, and doesn't stop the crawl. */
const patterns = (list: string[]): RegExp[] => list.flatMap((p) => { if (!p.trim() || p.length > 300) return []; try { return [new RegExp(p)]; } catch { return []; } });
const sameSite = (url: string, domain: string, subdomains: boolean): boolean => {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, ""), base = bare(domain);
  try { const host = bare(new URL(url).hostname); return host === base || (subdomains && host.endsWith(`.${base}`)); } catch { return false; }
};
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function crawl(job: Job, o: AuditRequest): Promise<Snapshot[]> {
  const inSitemap = new Set(o.seeds.map((s) => s.replace(/\/+$/, "").toLowerCase())), only = patterns(o.include_patterns), not = patterns(o.exclude_patterns), out: Snapshot[] = [];
  const kept = new Set<string>(), left: LeftOut = { skipped: 0, home: false, named: false };
  Object.assign(job, { robots: left });
  const mayRead = async (url: string): Promise<boolean> => {
    if (kept.has(url)) return false;
    const why = (await rulesOf(url)).refuses(url, { agent: o.user_agent ?? OUR_AGENT, respect: o.respect_robots });
    if (!why) return true;
    kept.add(url);
    Object.assign(left, { skipped: kept.size, home: left.home || new URL(url).pathname === "/", named: left.named || why === "named" });
    return false;
  };
  let queue: { url: string; depth: number }[] = [];
  for (const url of o.seeds.length ? o.seeds : [`https://${o.domain}/`]) if (!refused(url) && (await mayRead(url))) queue.push({ url, depth: 0 });
  const seen = new Set(queue.map((x) => key(x.url)));
  const wanted = (href: string) => href.startsWith("http") && sameSite(href, o.domain, o.include_subdomains) && (!only.length || only.some((p) => p.test(href))) && !not.some((p) => p.test(href));
  while (queue.length && out.length < o.max_pages) {
    const batch = queue.slice(0, o.concurrency);
    queue = queue.slice(o.concurrency);
    const read = await Promise.all(batch.map((x) => open(x.url, { agent: o.user_agent })));
    for (const [i, { url, depth }] of batch.entries()) {
      const result = read[i], page: Fetched = "page" in result ? result.page : { url, final: url, status: 0, finalStatus: 0, headers: {}, html: "", ms: 0 };
      const loaded = "page" in result && !notText(page.headers) ? page : { ...page, html: "" };
      const measured = snapshot(loaded, { depth, inSitemap: inSitemap.has(key(url)), domain: o.domain, compare: "page" in result });
      const snap: Snapshot = o.excerpt ? { ...measured, excerpt: mainText(rendered(loaded.html), 400) } : measured, checks = runChecks(o.snippets, "page" in result ? loaded : null);
      out.push(checks ? { ...snap, snippets: checks } : snap);
      if (out.length >= o.max_pages) break;
      if (depth >= o.max_depth) continue;
      for (const { href } of snap.internalLinks) {
        if (seen.has(key(href)) || !wanted(href) || !(await mayRead(href))) continue;
        if (out.length + queue.length >= o.max_pages * 2) break;
        seen.add(key(href));
        queue.push({ url: href, depth: depth + 1 });
      }
    }
    job.done = out.length;
    job.total = Math.min(o.max_pages, out.length + queue.length);
    // Long enough to see its progress, and to let the server answer other requests between batches.
    await pause(Math.min(2000, Math.max(40, o.delay_ms)));
  }
  return out;
}

const BOTS: [bot: string, vendor: string, kind: string, critical: boolean][] = [
  ["OAI-SearchBot", "OpenAI", "search", true], ["ChatGPT-User", "OpenAI", "user", true], ["GPTBot", "OpenAI", "training", false], ["PerplexityBot", "Perplexity", "search", true], ["Perplexity-User", "Perplexity", "user", true],
  ["Claude-SearchBot", "Anthropic", "search", true], ["Claude-User", "Anthropic", "user", true], ["ClaudeBot", "Anthropic", "training", false], ["Googlebot", "Google", "search", true], ["Google-Extended", "Google", "training", false],
  ["CCBot", "Common Crawl", "training", false], ["Bytespider", "ByteDance", "training", false], ["Amazonbot", "Amazon", "search", false], ["Applebot-Extended", "Apple", "training", false],
];

/** What robots.txt keeps each AI crawler out of. A crawler with no rules of its own follows the rules for "*". */
function bots(robots: string | null) {
  const groups = new Map<string, string[]>();
  let agents: string[] = [], rules: string[] = [];
  const flush = () => { for (const a of agents) groups.set(a.toLowerCase(), [...(groups.get(a.toLowerCase()) ?? []), ...rules]); };
  for (const line of (robots ?? "").split(/\r?\n/)) {
    const m = /^(user-agent|disallow|allow)\s*:\s*(.*)$/i.exec(line.replace(/#.*$/, "").trim());
    if (!m) continue;
    if (/^user-agent$/i.test(m[1])) {
      if (rules.length) { flush(); agents = []; rules = []; }
      agents.push(m[2].trim());
    } else if (/^disallow$/i.test(m[1]) && m[2].trim()) rules.push(m[2].trim());
  }
  flush();
  return BOTS.map(([bot, vendor, kind, critical]) => ({ bot, vendor, kind, critical, allowed: !(groups.get(bot.toLowerCase()) ?? groups.get("*") ?? []).some((r) => r === "/" || r === "/*") }));
}

async function siteChecks(domain: string, pages: Snapshot[]): Promise<object> {
  const [robots, llms, full] = await Promise.all(["robots.txt", "llms.txt", "llms-full.txt"].map(async (name) => {
    const url = `https://${domain}/${name}`;
    return (await keptFromUs(url)) ? null : file(url);
  }));
  const urls = pages.map((p) => p.url.toLowerCase());
  return {
    domain, robotsFound: robots !== null, aiBots: bots(robots), llmsTxt: { found: llms !== null, valid: !!llms && /^﻿?#\s+\S/m.test(llms) && llms.includes(">"), fullFound: full !== null },
    hasAbout: urls.some((u) => /\/(about|about-us|company)\b/.test(u)), hasContact: urls.some((u) => /\/(contact|contact-us)\b/.test(u)),
    orgSchema: pages.some((p) => p.schemaTypes.some((t) => /organization/i.test(t))), orgSameAs: pages.some((p) => /sameas/i.test(JSON.stringify(p.jsonLd))), multiLang: pages.some((p) => p.hreflang.length > 0),
  };
}

/** Starts a crawl and returns its id. It keeps the day the request was about (../../asof.ts) until it finishes. */
export function startAudit(o: AuditRequest): string {
  const job: Job = { id: randomUUID().replace(/-/g, ""), status: "running", done: 0, total: 0, error: null, pages: null, site: null, robots: {} }, all = jobs();
  all.set(job.id, job);
  for (const [id, old] of all) { if (all.size <= KEEP) break; if (old.status !== "running") all.delete(id); }
  void (async () => {
    try {
      const pages = await crawl(job, o);
      Object.assign(job, { pages, site: await siteChecks(o.domain, pages), status: "done" });
    } catch (err) {
      Object.assign(job, { status: "error", error: (err as Error).message });
    }
  })();
  return job.id;
}

export function auditStatus(id: string): object {
  const job = jobs().get(id);
  if (!job) return { status: "error", done: 0, total: 0, error: "not_found" };
  const { status, done, total, error, pages, site, robots } = job;
  return { status, done, total, error, pages, site, robots };
}
