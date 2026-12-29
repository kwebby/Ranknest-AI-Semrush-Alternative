/**
 * robots.txt, as RFC 9309 has it, and what the app makes of it. The same rules as crawler/robots.py: change them together.
 *
 * Two promises, and they aren't the same:
 * - A site that names RanknestAI-SelfHosted, or RanknestAIBot, in its robots.txt is obeyed by everything that reads a website
 *   here, whatever name an audit reads under and whatever was switched off. Where it names both, the first says what holds. So
 *   a page is read with fetchSite, never with fetchPublic; a picture or a file a page shows may use fetchPublic.
 * - What a site tells every crawler (`User-agent: *`), or the crawler whose name was chosen for an audit, is obeyed by
 *   whole-site crawls unless "Respect robots.txt" was switched off, for a site of one's own.
 *
 * Server-only. No pattern is ever built from the file, so no site can make reading it slow.
 */

import { OUR_AGENT, OUR_NAMES } from "./agent";
import { fetchPublic, type PublicFetchOptions, type PublicResponse } from "./publicUrl";

/** What the standard asks a reader to take at least (section 2.5). */
const MAX_BYTES = 512 * 1024;
const MAX_RULES = 5000;
const KEEP_MS = 3_600_000;
const KEEP_MANY = 500;
const TIMEOUT_MS = 10_000;

/** The answer for a page its site keeps from us: the crawler's (crawler/app.py NAMED_US) and that of the app's own readers. */
export const NAMED_US = "refused: robots.txt names this crawler";
/** Is that why a page wasn't read? Then no reader of ours may try it again. */
export const namedUs = (error: unknown): boolean => String(error ?? "").startsWith("refused: robots.txt");

/** One character as its bytes, %-escaped. */
const escaped = (c: string): string => [...Buffer.from(c, "utf8")].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join("");

/**
 * One spelling for a path or a rule: letters that needn't be %-escaped aren't, what an address can't hold as it is (anything
 * outside ASCII, a space, a quote) is, and an escaped character that means something (%2F) stays apart from the plain one.
 */
const spelled = (path: string): string =>
  path
    .replace(/[^A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]/gu, escaped)
    .replace(/%([0-9A-Fa-f]{2})/g, (whole, hex: string) => {
      const c = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9\-._~]/.test(c) ? c : whole.toUpperCase();
    });

class Rule {
  readonly length: number;
  private readonly end: boolean;
  private readonly parts: string[];

  constructor(
    readonly allow: boolean,
    path: string,
  ) {
    const rule = spelled(/^[/*]/.test(path) ? path : `/${path}`);
    this.length = rule.length;
    this.end = rule.endsWith("$");
    this.parts = (this.end ? rule.slice(0, -1) : rule).split(/\*+/);
  }

  /** Part after part, each at the first place it is found: no going back, so no rule can make this slow. */
  fits(path: string): boolean {
    const { parts, end } = this;
    if (!path.startsWith(parts[0])) return false;
    let at = parts[0].length;
    if (parts.length === 1) return !end || at === path.length;
    for (let i = 1; i < parts.length - 1; i++) {
      const found = path.indexOf(parts[i], at);
      if (found < 0) return false;
      at = found + parts[i].length;
    }
    const last = parts[parts.length - 1];
    return end ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
  }
}

/**
 * The rules for one name. The longest rule that fits decides, and Allow wins a tie. They are kept as the file has them, in
 * blocks that names share: a file with thousands of names over thousands of rules would fill the memory if each had a copy.
 */
class Group {
  readonly blocks: Rule[][] = [];

  allows(path: string): boolean {
    let best: Rule | null = null;
    let seen = 0;
    for (const block of this.blocks) {
      for (const rule of block) {
        if (++seen > MAX_RULES) return best?.allow ?? true;
        if ((!best || rule.length > best.length || (rule.length === best.length && rule.allow && !best.allow)) && rule.fits(path)) best = rule;
      }
    }
    return best?.allow ?? true;
  }
}

/** Is `name` in `line` as a word of its own ("Googlebot" isn't in "Googlebot-Image")? Both in lower case. */
function hasName(line: string, name: string): boolean {
  const part = (c: string | undefined) => !!c && /[a-z0-9_-]/.test(c);
  for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
    if (!part(line[at - 1]) && !part(line[at + name.length])) return true;
  }
  return false;
}

export interface Reading {
  /** The User-Agent the page is read under: ours, or the one chosen for an audit. */
  agent?: string;
  /** False when "Respect robots.txt" was switched off. What names us holds either way. */
  respect?: boolean;
}

/** One robots.txt. */
export class Robots {
  private readonly groups = new Map<string, Group>();

  constructor(text: string) {
    let names = new Set<string>();
    let block: Rule[] | null = null;
    for (const raw of text.replace(/^\uFEFF+/, "").split(/\r\n|\r|\n/)) {
      const line = raw.split("#", 1)[0];
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (key === "user-agent") {
        if (block) [names, block] = [new Set(), null];
        // "RanknestAI-SelfHosted/1.0" and "RanknestAI-SelfHosted" are the same name.
        const name = value === "*" ? "*" : (/^[A-Za-z0-9_-]+/.exec(value)?.[0] ?? "").toLowerCase();
        if (!name) continue;
        names.add(name);
        if (!this.groups.has(name)) this.groups.set(name, new Group());
      } else if (key === "allow" || key === "disallow") {
        if (!block) {
          block = [];
          for (const name of names) this.groups.get(name)!.blocks.push(block);
        }
        // "Disallow:" with nothing says nothing.
        if (value && names.size && block.length < MAX_RULES) block.push(new Rule(key === "allow", value));
      }
    }
  }

  /** The rules for a whole User-Agent line: those of the longest name in it that has any, else those for everybody.
   *  The web address in it is no name. */
  private forAgent(agent: string): Group | undefined {
    const line = agent.toLowerCase().replace(/https?:\/\/\S+/g, " ");
    let own = "";
    for (const name of this.groups.keys()) if (name !== "*" && name.length > own.length && hasName(line, name)) own = name;
    return this.groups.get(own || "*");
  }

  /** The rules for this copy by name: under its own, else under RanknestAIBot. */
  private named(): Group | undefined {
    const name = OUR_NAMES.map((n) => n.toLowerCase()).find((n) => this.groups.has(n));
    return name ? this.groups.get(name) : undefined;
  }

  /** Why `url` may not be read: "named" when the site keeps this copy out by name, "closed" when its other rules do. */
  refuses(url: string, { agent = OUR_AGENT, respect = true }: Reading = {}): "named" | "closed" | null {
    let path: string;
    try {
      const u = new URL(url);
      path = spelled(u.pathname + u.search).slice(0, 8192);
    } catch {
      return null;
    }
    if (path === "/robots.txt") return null;
    if (this.named()?.allows(path) === false) return "named";
    return respect && this.forAgent(agent)?.allows(path) === false ? "closed" : null;
  }
}

const NOTHING = new Robots("");
/** Kept outside the module, so every bundle of the server shares it. */
const kept = ((globalThis as { __rnRobots?: Map<string, { until: number; robots: Promise<Robots> }> }).__rnRobots ??= new Map());

/** For tests: read every robots.txt again, or take `all` for every site's and read none. */
export function forgetRobots(all?: string): void {
  kept.clear();
  if (all !== undefined) kept.set("*", { until: Infinity, robots: Promise.resolve(new Robots(all)) });
}

async function read(origin: string, trustHost?: string): Promise<Robots> {
  const res = await fetchPublic(`${origin}/robots.txt`, { maxBytes: MAX_BYTES, truncate: true, timeoutMs: TIMEOUT_MS, maxRedirects: 5, userAgent: OUR_AGENT, trustHost });
  // A page in its place (many sites answer every address with one) isn't a robots.txt.
  return res?.status === 200 && !/html/i.test(res.contentType ?? "") ? new Robots(res.buf.toString("utf8")) : NOTHING;
}

/**
 * The robots.txt that holds for `url`, kept for an hour. A site without one, or whose one can't be read, says nothing.
 * `trustHost`: as for fetchPublic. Never throws.
 */
export async function robotsOf(url: string, trustHost?: string): Promise<Robots> {
  let origin: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return NOTHING;
    origin = u.origin;
  } catch {
    return NOTHING;
  }
  const key = trustHost ? `${origin} ${trustHost}` : origin;
  const now = Date.now();
  const known = kept.get("*") ?? kept.get(key);
  if (known && known.until > now) return known.robots;
  kept.delete(key);
  while (kept.size >= KEEP_MANY) kept.delete(kept.keys().next().value!);
  // Kept from the moment it is asked for, so pages read side by side ask once.
  const robots = read(origin, trustHost).catch(() => NOTHING);
  kept.set(key, { until: now + KEEP_MS, robots });
  return robots;
}

/** Whether the site names this copy and doesn't want it on this page. */
export async function keepsUsOut(url: string, trustHost?: string): Promise<boolean> {
  return (await robotsOf(url, trustHost)).refuses(url, { respect: false }) === "named";
}

/**
 * fetchPublic for a page of somebody's website: null too when the site's robots.txt names this copy and keeps it off
 * that page, or off one it redirects to.
 */
export async function fetchSite(url: string, opts: PublicFetchOptions): Promise<PublicResponse | null> {
  const mayOpen = async (at: string): Promise<boolean> => !(await keepsUsOut(at, opts.trustHost));
  // Asked before the page's own time starts, so a slow robots.txt doesn't use it up.
  if (!(await mayOpen(url))) return null;
  return fetchPublic(url, { ...opts, mayOpen });
}
