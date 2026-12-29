/**
 * Which brand a name means, and Brand Performance's comparison rows.
 *
 * Names used to count as the same brand when one was inside the other, so for the brand "Trail", the
 * competitor "Trail Review" was marked "You" too. The report took the biggest "You" row as the user's,
 * so it could show the competitor's Share of Voice and rank as theirs.
 *
 * Pure: no requests, no I/O.
 */

/** Words a brand can have after its name and still be the same brand: "Harbor Lane Eyewear", "Acme Inc." */
const ENDINGS = new Set(
  "inc incorporated llc ltd limited plc co company corp corporation gmbh com official store shop online eyewear eyeglasses glasses sunglasses optical".split(" "),
);

const lower = (value: string): string => value.trim().toLowerCase();

/** The name without case, accents, spaces, punctuation, "The" in front, or an ending from the list above. */
function coreOf(name: string): string {
  const plain = name.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").normalize("NFKC").toLowerCase();
  // + and # count as letters: Disney+ isn't Disney.
  const words = plain.match(/[\p{L}\p{M}\p{N}+#]+/gu) ?? [];
  const all = words.length > 1 && words[0] === "the" ? words.slice(1) : words;
  let end = all.length;
  while (end > 1 && ENDINGS.has(all[end - 1])) end--;
  // A name made only of those words ("Optical Store") is the whole name.
  return (end === 1 && ENDINGS.has(all[0]) ? all : all.slice(0, end)).join("");
}

/** "Harbor Lane", "harborlane" and "Harbor Lane Eyewear" are one brand, and so are "Example" and "example.com". "Trail" and "Trail Review" aren't. */
export function sameBrand(a: string, b: string): boolean {
  const core = coreOf(a);
  return !!core && core === coreOf(b);
}

/**
 * The same name, whatever its case. Use this for rows: each one has the name the app asked about, so
 * only that name is the user's.
 */
export const sameName = (a: string, b: string): boolean => lower(a) === lower(b);

/** The competitors to ask about: each once, and never the user's own brand, whose mentions would count twice. */
export const competitorNames = (names: readonly string[], brand: string): string[] =>
  names
    .map((name) => name.trim())
    .filter((name, i, all) => name && !sameName(name, brand) && all.findIndex((other) => sameName(other, name)) === i);

/** The AI's answer keeps this much of a name (brandperf.ts analyzeCompetitors). */
export const AI_NAME_MAX = 40;

/** Every name that `written` is exactly, or is cut short from. */
const exactly = (written: string, names: readonly string[]): string[] =>
  names.filter((name) => sameName(name, written) || sameName(name.slice(0, AI_NAME_MAX), written));

/**
 * Which of `names` a name written by an AI means. Null when it could be more than one of them, or none:
 * one brand's score must never go to another.
 */
export function matchBrand(written: string, names: readonly string[]): string | null {
  if (!written.trim()) return null;
  const exact = exactly(written, names);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const same = names.filter((name) => sameBrand(name, written));
  return same.length === 1 ? same[0] : null;
}

/**
 * The AI's scores, each under the name of the competitor it's for. One that fits none, or a second for
 * the same competitor, is left out. A score under the exact name always beats one under a similar name.
 */
export function scoresByName<T extends { brand: string }>(scores: readonly T[] | null, competitors: readonly string[]): T[] | null {
  if (!scores) return null;
  const found = new Map<string, T>();
  const exact = scores.filter((score) => exactly(score.brand, competitors).length);
  for (const score of [...exact, ...scores.filter((other) => !exact.includes(other))]) {
    const name = matchBrand(score.brand, competitors);
    if (name && !found.has(name)) found.set(name, { ...score, brand: name });
  }
  return [...found.values()];
}

/** The comparison table, biggest Share of Voice first, with the user's own share and place (0 when they have no row). */
export function comparisonRows(
  entries: readonly (readonly [name: string, value: { mentions: number }])[],
  brand: string,
  ownSentiment: number,
  scores: readonly { brand: string; sentiment: number }[] | null,
) {
  const total = entries.reduce((sum, [, value]) => sum + value.mentions, 0) || 1;
  const rows = entries
    .map(([name, value]) => {
      const isYou = sameName(name, brand);
      return {
        brand: name,
        sov: Math.round((value.mentions / total) * 1000) / 10,
        sentiment: isYou ? ownSentiment : (scores?.find((score) => score.brand === name)?.sentiment ?? 0),
        mentions: value.mentions,
        isYou,
      };
    })
    .sort((a, b) => b.sov - a.sov);
  return { rows, sov: rows.find((row) => row.isYou)?.sov ?? 0, rank: rows.findIndex((row) => row.isYou) + 1 };
}
