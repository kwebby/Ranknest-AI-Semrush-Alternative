/**
 * Embeddings. Each word, pair of words and shared meaning adds to a few fixed places in the list, so texts about
 * the same thing end up close together. The same text always gives the same numbers, one unit long.
 */
import { createHash } from "node:crypto";

/** Words that mean nearly the same thing. They share a place, so "rain" finds "waterproof". */
const ALIKE = [
  "tent tents flysheet shelter pitch", "waterproof rain wet leak leaks water seam seams sealer repellent damp", "shoe shoes runner runners footwear boot boots sneaker sole outsole", "trail hike hikes hiking trek trekking walk walking route",
  "run running runner jog", "backpack backpacks rucksack pack packing packs daypack bag bring carry", "warm warmth insulation insulated cold winter snow freezing", "down synthetic puffer jacket jackets fill loft coat", "stove stoves cook cooking burner fuel boil canister",
  "sleep sleeping night", "clean cleaning wash washing laundry soap dry dryer", "merino wool layer layers base thermal clothing", "grip traction lug lugs rock mud muddy slippery", "fit size sizing width", "light lightweight ultralight weight heavy",
  "price cost cheap budget buy pricing", "best top recommended choose choosing pick guide compare comparison versus", "keyword keywords query queries search searches", "rank ranking rankings position positions", "traffic clicks visits impressions visitors",
  "index indexed indexing crawl crawled crawling sitemap", "link links backlink backlinks anchor linking", "audit issue issues error errors health technical", "content article post blog write writing draft", "ai assistant chatgpt gemini claude perplexity llm answer answers",
];
const MEANING = new Map(ALIKE.flatMap((list, i) => list.split(" ").map((w) => [w, i] as const)));
const SKIP = new Set("a an the and or of to in on for with without your you how what why when which who is are be at by from our we it its this that these those into about than more most can do does get not no as if so i my me they their will just also any all but".split(" "));

/** One form for a word's endings, so "tents" and "tent" match. */
const stem = (w: string): string => (w.length > 4 ? w.replace(/(ing|ies|ers|er|ed|es|s)$/, "") || w : w.length > 3 ? w.replace(/s$/, "") : w);

export function embedding(text: string, size: number): number[] {
  const v = new Float64Array(size);
  const add = (key: string, weight: number) => {
    const h = createHash("sha1").update(key).digest();
    // Three places per item, each up or down, so different items rarely cancel each other out.
    for (let i = 0; i < 3; i += 1) v[h.readUInt32BE(i * 4) % size] += (h[12 + i] & 1 ? 1 : -1) * weight;
  };
  const words = text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu)?.filter((w) => !SKIP.has(w)).slice(0, 4000) ?? [];
  const counts = new Map<string, number>();
  const tally = (key: string, n = 1) => counts.set(key, (counts.get(key) ?? 0) + n);
  words.forEach((w, i) => {
    tally(`w:${stem(w)}`);
    const meaning = MEANING.get(w);
    if (meaning !== undefined) tally(`m:${meaning}`);
    if (i) tally(`p:${stem(words[i - 1])} ${stem(w)}`, 0.4);
  });
  // A word used twenty times counts about four times as much as one used once.
  for (const [key, n] of counts) add(key, (key.startsWith("m:") ? 1.5 : 1) * (1 + Math.log(Math.max(1, n))) * (n < 1 ? n : 1));
  // Every text shares this, as real embeddings do: unrelated texts are still a little alike.
  add("text", counts.size ? Math.sqrt(counts.size) * 0.22 : 1);
  const length = Math.hypot(...v) || 1;
  return Array.from(v, (x) => Math.round((x / length) * 1e8) / 1e8);
}

/** Each embedding model's length. Version 3 models can return shorter ones. */
export const sizeOf = (model: string): number | null => (/text-embedding-3-large$/.test(model) ? 3072 : /text-embedding-(3-small|ada-002)$/.test(model) ? 1536 : null);
