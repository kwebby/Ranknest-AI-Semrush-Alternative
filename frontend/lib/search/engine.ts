/**
 * Which search engine a view shows: Google (Search Console), Bing (Bing Webmaster Tools), or both
 * merged (lib/search/merge). One list of names, labels and colours for the whole app, so every page
 * shows Google and Bing the same way: Google is var(--s1), Bing var(--s2), merged totals in ink, and
 * every mark carries the engine's logo and its name, never colour alone.
 *
 * Pure: client-safe.
 */

export type Engine = "google" | "bing" | "both";
/** A real engine, not the merge of both. */
export type SingleEngine = Exclude<Engine, "both">;

export const ENGINES: readonly Engine[] = ["google", "bing", "both"];
export const SINGLE_ENGINES: readonly SingleEngine[] = ["google", "bing"];
export const DEFAULT_ENGINE: Engine = "google";

/** The address parameter that names the engine (?engine=bing). */
export const ENGINE_PARAM = "engine";
/** Where the last engine picked is remembered, for pages opened without ?engine=. */
export const ENGINE_STORAGE_KEY = "rn.engine";

export const ENGINE_LABEL: Record<Engine, string> = { google: "Google", bing: "Bing", both: "Both" };
/** The engines' own logos (BrandIcon names). */
export const ENGINE_BRAND: Record<SingleEngine, "google" | "bing"> = { google: "google", bing: "bing" };
/** Chart colours. Text never uses them: it stays ink, ink2 or ink3. */
export const ENGINE_COLOR: Record<Engine, string> = { google: "var(--s1)", bing: "var(--s2)", both: "var(--ink)" };

export function isEngine(value: unknown): value is Engine {
  return value === "google" || value === "bing" || value === "both";
}

/** "Bing", " BOTH " → the engine; anything else → `fallback`. */
export function parseEngine(value: unknown, fallback: Engine = DEFAULT_ENGINE): Engine {
  if (typeof value !== "string") return fallback;
  const v = value.trim().toLowerCase();
  return isEngine(v) ? v : fallback;
}

export const engineLabel = (engine: Engine): string => ENGINE_LABEL[engine];

/** The real engines a view adds up: both of them for "both". */
export const enginesOf = (engine: Engine): SingleEngine[] => (engine === "both" ? ["google", "bing"] : [engine]);
