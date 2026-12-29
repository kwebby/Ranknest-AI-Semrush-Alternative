/**
 * Where a paid research lookup runs: the `location` (a country) and `language` (a code) the
 * research tools take, checked against the very list the pages' pickers show (GET /api/locations,
 * lib/dataforseo/locations — DataForSEO's countries, or the built-in short list without a login).
 *
 * The app stores no default market (every research page opens on United States / English and keeps
 * no choice), so a call that names neither runs there too, and its headline says so. A name the
 * list does not know is refused before anything is asked or spent, with the closest names it does
 * know, so the model corrects it instead of the user paying for the wrong market.
 *
 * Server-only.
 */

import { clean, hint, str } from "./kit";
import { services } from "./services";
import type { ToolArgs, ToolParameterSchema, ToolResult } from "./types";

export const DEFAULT_LOCATION = "United States";
export const DEFAULT_LANGUAGE = "en";
export const WORLDWIDE = "Worldwide";

export interface Locale {
  /** The country as the list spells it, or "Worldwide" (AI visibility only). */
  location: string;
  /** The language code, "" for every language (a Worldwide AI visibility run). */
  language: string;
  /** Neither was given: the pages' own default market. */
  defaulted: boolean;
}

/** The two parameters, for a tool's JSON schema. */
export function localeParams(opts: { worldwide?: boolean } = {}): ToolParameterSchema["properties"] {
  return {
    location: {
      type: "string",
      description: `Country to research, as the research pages name it (e.g. "United Kingdom", "Germany")${opts.worldwide ? ', or "Worldwide"' : ""}. Default ${DEFAULT_LOCATION}.`,
    },
    language: {
      type: "string",
      description: `Language code (e.g. "en", "de", "es"). Default ${DEFAULT_LANGUAGE}; pass the market's own language for a non-English country.`,
    },
  };
}

/** How the model and users commonly shorten a country the list spells out. */
const COUNTRY_ALIASES: Record<string, string> = {
  us: "United States",
  usa: "United States",
  "u.s.": "United States",
  "u.s.a.": "United States",
  america: "United States",
  "united states of america": "United States",
  uk: "United Kingdom",
  "u.k.": "United Kingdom",
  gb: "United Kingdom",
  "great britain": "United Kingdom",
  britain: "United Kingdom",
  england: "United Kingdom",
  uae: "United Arab Emirates",
};

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

/** Up to `n` names from `names` that look like `wanted`: same start, contains, or shares a word. */
function closeMatches(wanted: string, names: string[], n = 6): string[] {
  const w = fold(wanted);
  const words = w.split(/[^a-z0-9]+/).filter((x) => x.length >= 3);
  const score = (name: string): number => {
    const f = fold(name);
    if (f.startsWith(w) || w.startsWith(f)) return 1000 - f.length;
    if (f.includes(w) || w.includes(f)) return 500;
    // A typo ("United Kingdon"): the longer the shared start, the closer; shared words count too.
    let prefix = 0;
    while (prefix < f.length && prefix < w.length && f[prefix] === w[prefix]) prefix++;
    const shared = words.filter((x) => f.includes(x)).length;
    return prefix >= 2 || shared ? prefix + 3 * shared : 0;
  };
  return names
    .map((name) => ({ name, s: score(name) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.name.localeCompare(b.name))
    .slice(0, n)
    .map((x) => x.name);
}

/**
 * The market a call runs in, or the hint that refuses it. Only a call that names a location or a
 * language loads the list (cached for the process; a GET reference call, never a billed lookup).
 */
export async function resolveLocale(args: ToolArgs, href: string, opts: { worldwide?: boolean } = {}): Promise<Locale | ToolResult> {
  const rawLocation = str(args.location, args.country, args.location_name);
  const rawLanguage = str(args.language, args.language_code, args.lang);
  if (!rawLocation && !rawLanguage) return { location: DEFAULT_LOCATION, language: DEFAULT_LANGUAGE, defaulted: true };

  let location = DEFAULT_LOCATION;
  const worldwide = !!opts.worldwide && /^(worldwide|global|all|all countries|everywhere)$/i.test(rawLocation);
  const list = await services().listLocations();
  if (worldwide) {
    location = WORLDWIDE;
  } else if (rawLocation) {
    const wanted = fold(rawLocation);
    const aliased = COUNTRY_ALIASES[wanted];
    const found = list.countries.find((c) => fold(c.name) === wanted) ?? (aliased ? list.countries.find((c) => c.name === aliased) : undefined);
    if (!found) {
      const close = closeMatches(rawLocation, list.countries.map((c) => c.name));
      return hint(
        `Unknown location “${clean(rawLocation, 60)}” — nothing was looked up.`,
        href,
        `Pass a country exactly as the research pages list it${opts.worldwide ? ' (or "Worldwide")' : ""}.${close.length ? ` Close matches: ${close.join(", ")}.` : ` The list has ${list.countries.length} countries, e.g. ${list.countries.slice(0, 5).map((c) => c.name).join(", ")}.`} Nothing was asked or spent.`,
      );
    }
    location = found.name;
  }

  // Worldwide spans every language: the page hides the language picker there.
  if (location === WORLDWIDE) return { location, language: "", defaulted: false };
  let language = DEFAULT_LANGUAGE;
  // AI visibility can also read every language of one country (its service's "all").
  if (opts.worldwide && /^(all|all languages|any)$/i.test(rawLanguage)) return { location, language: "", defaulted: false };
  if (rawLanguage) {
    const wanted = fold(rawLanguage);
    const found = list.languages.find((l) => fold(l.code) === wanted) ?? list.languages.find((l) => fold(l.name) === wanted);
    if (!found) {
      const close = closeMatches(rawLanguage, list.languages.map((l) => l.name))
        .map((name) => list.languages.find((l) => l.name === name)!)
        .map((l) => `${l.name} (${l.code})`);
      return hint(
        `Unknown language “${clean(rawLanguage, 40)}” — nothing was looked up.`,
        href,
        `Pass a language code the research pages offer.${close.length ? ` Close matches: ${close.join(", ")}.` : ` E.g. ${list.languages.slice(0, 6).map((l) => `${l.name} (${l.code})`).join(", ")}.`} Nothing was asked or spent.`,
      );
    }
    language = found.code;
  }
  return { location, language, defaulted: false };
}

export const isLocale = (v: Locale | ToolResult): v is Locale => "location" in v && typeof (v as Locale).location === "string";

/** "United Kingdom, de" / "Worldwide, all languages", for headlines and cards. */
export const localeLabel = (l: Locale): string => `${l.location}, ${l.language || "all languages"}`;
