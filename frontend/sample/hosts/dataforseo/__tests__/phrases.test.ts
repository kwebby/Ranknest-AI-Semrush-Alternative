/** Every search the sample services make up has to be one that people could really type. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { missed } from "../../ai/__tests__/setup";
import { QUERIES } from "../../../world";
import { expandKeywords, predictFanout, promptIdeas } from "../../ai/replies-search";
import { answerFor, type Engine } from "../answers";
import { relatedTo, siteKeywords, suggestionsFor } from "../keywords";
import { around, canAdd, oneOf, repeats, several } from "../phrases";
import { topicFor } from "../../ai/topics";

const ENGINES: Engine[] = ["ai_overview", "ai_mode", "chatgpt", "gemini", "claude", "perplexity"];
/** Seeds that used to go wrong, the sample site's own searches, and subjects that have nothing to do with it. */
const SEEDS = [...new Set([
  "trekking poles for snow", "camping hammock", "top rated camping hammock 2026", "compact sun hoodie reviews", "best bivy sack brands", "fuel canister for women", "repair kit for men", "cooler for men", "how to pack a backpack", "how to start a campfire",
  "How to wash merino wool?", "What should I know about trail running shoes for women?", "best tent for rain", "sleeping pad r value chart", "headlamp lumens guide", "tent pole repair", "winter camping", "hardshell vs softshell jacket", "example student discount", "example.com",
  "crm", "email marketing for cafes", "gifts for hikers", "standing desks for tall people", "yoga mats", ...QUERIES.slice(0, 80).map((q) => q.q),
])];

/** Its own check, so a mistake in repeats() can't hide one: the same word twice, apart from small words and comparisons. */
function twice(search: string): string | undefined {
  if (/ vs\.? | or |step by step|side by side/.test(search)) return undefined;
  const words = (search.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !/^(?:a|an|the|to|of|in|on|for|and|is|are|do|does|i|you|it|my|when|what|how|can|should|with)$/.test(w)).map((w) => w.replace(/s$/, ""));
  return words.find((w, i) => words.indexOf(w) !== i);
}
const made = (seed: string): [string, string[]][] => [
  ["related", relatedTo(seed)], ["suggestions", suggestionsFor(seed)], ["expanded", expandKeywords(`Seed keyword: "${seed}"\nGive at least 40`)],
  ["predicted", predictFanout(`**BEGIN DATA**\nKeyword: ${seed}\n**END DATA**`).queries.map((q) => q.query)],
  ["prompts", promptIdeas(`Topic: "${seed}"\naround 10 concise`, "Prefer these categories: How-tos, Questions, Pain points, Comparisons, Best of, Definitions, Use cases.").map((p) => p.prompt)],
  ...ENGINES.map((e): [string, string[]] => [`fan-out, ${e}`, answerFor(seed, e).fanOut]),
];

describe("Made-up searches", () => {
  it("never say the same thing twice", () => {
    for (const seed of SEEDS) for (const [from, list] of made(seed)) for (const search of list) assert.equal(twice(search) ?? "", "", `${from}, for “${seed}”: ${search}`);
    for (const search of ["trekking poles for snow trekking poles for snow", "top rated camping hammock 2026 2026", "trail running shoes for women for men", "repair kit repair"]) assert.ok(repeats(search), search);
    for (const search of ["4 season tent vs 3 season tent", "how to pack a backpack step by step", "best trail running shoes for women"]) assert.ok(!repeats(search), search);
  });
  it("never add words that don't suit the subject", () => {
    const odd = [/^(?:goal|cost|forecast|layers|setup|preparation|upkeep) [a-z]/, /^rated /, /\b20\d\d 20\d\d\b/, /^how to .* (?:20\d\d|comparison)$/, /^(?:good|new|small) .* (?:tips|guide|comparison)$/, /\?./, /\b(?:best|common) (?:how|what) |\bchoose how /];
    for (const seed of SEEDS) for (const [from, list] of made(seed)) for (const search of list) for (const re of odd) assert.doesNotMatch(search, re, `${from}, for “${seed}”: ${search}`);
    // "For women" and "for men" only suit things people wear, or that have to fit. A seed can still be odd: the app sent it.
    for (const thing of ["fuel canister", "repair kit", "cooler", "water filter", "camping hammock", "bear canister"]) for (const [from, list] of made(thing)) for (const search of list) assert.doesNotMatch(search, / for (?:women|men|seniors|tall people)\b/, `${from}: ${search}`);
    assert.ok(canAdd("trail running shoes", "for women") && !canAdd("trail running shoes for women", "for men") && !canAdd("fuel canister", "for women") && !canAdd("best tents 2026", "2026"));
  });
  it("still give every kind of seed enough to show", () => {
    for (const seed of SEEDS) {
      assert.ok(relatedTo(seed).length >= 5, `${seed}: ${relatedTo(seed).length} related`);
      assert.ok(predictFanout(`**BEGIN DATA**\nKeyword: ${seed}\n**END DATA**`).queries.length >= 6, `${seed}: too few predicted`);
      for (const e of ENGINES) assert.ok(answerFor(seed, e).fanOut.length >= 3, `${seed}, ${e}: ${answerFor(seed, e).fanOut.join(" | ")}`);
      assert.equal(suggestionsFor(seed)[0], seed.toLowerCase().replace(/[?]$/, ""));
    }
    for (const seed of ["trail running shoes", "camping hammock", "yoga mats"]) assert.ok(suggestionsFor(seed).length >= 60, `${seed}: ${suggestionsFor(seed).length}`);
  });
  it("use the right form of a word, and always come out the same", () => {
    assert.deepEqual(["water filter", "hiking boots", "tent for rain", "sun hoodie"].map((x) => [several(x), oneOf(x)]), [["water filters", "a water filter"], ["hiking boots", "hiking boots"], ["tents for rain", "a tent for rain"], ["sun hoodies", "a sun hoodie"]]);
    for (const seed of ["trekking poles for snow", "crm"]) assert.deepEqual(around(seed, topicFor(seed), 2026), around(seed, topicFor(seed), 2026));
    // Words other than the site's own searches, which come from world.ts and search.ts.
    const own = new Set(QUERIES.map((q) => q.q)), keywords = siteKeywords().map((k) => k.keyword).filter((k) => !own.has(k));
    assert.ok(keywords.length > 800);
  });
  it("sends nothing anywhere", () => assert.deepEqual(missed(), []));
});
