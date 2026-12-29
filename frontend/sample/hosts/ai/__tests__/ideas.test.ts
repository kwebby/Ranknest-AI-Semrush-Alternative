/** Query Fan-Out's content ideas, using the app's own prompts and the code that reads the replies. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codeMistakes, missed } from "./setup";
import { fanoutGroups, fanoutMerged } from "../content-ideas";
import { coreOf, repeats, suits } from "../../dataforseo/phrases";
import { pagesOf } from "../../../site";
import { BATCH_QUERIES, MAX_OPPORTUNITIES, batchMessages, mergeMessages, parseBatch, parseMerged, type PlanItem } from "@/lib/geo/fanout/opportunities";
import type { Opportunity } from "@/lib/geo/fanout/model";

const SITE = "https://example.com";
type Row = [query: string, page: string | null, keyword: string];
let id = 0;
const plan = (rows: Row[]): PlanItem[][] => {
  const items = rows.map(([query, page, keyword], i) => ({ n: (i % BATCH_QUERIES) + 1, key: query, query, level: page ? ("weak" as const) : ("none" as const), url: page && SITE + page, heading: null, keywords: keyword ? [keyword] : [] }));
  return Array.from({ length: Math.ceil(items.length / BATCH_QUERIES) }, (_, i) => items.slice(i * BATCH_QUERIES, (i + 1) * BATCH_QUERIES));
};
/** What the app would save: each batch's ideas, merged when there's more than one batch. */
function ideasFor(rows: Row[], site = "example.com"): Opportunity[] {
  const next = () => `o${(id += 1)}`, batches = plan(rows), found = batches.flatMap((b) => parseBatch(JSON.stringify(fanoutGroups(batchMessages(site, b)[1].content)), b, next));
  return batches.length > 1 ? parseMerged(JSON.stringify(fanoutMerged(mergeMessages(site, found)[1].content)), found, next) : found;
}

/** Searches like the ones saved in the sample data, odd ones included. */
const SAVED: Row[] = [
  ["merino base layers comparison", "/blog/base-layer-mistakes", "base layer"], ["does merino wool smell", "/blog/base-layer-mistakes", "base layer"], ["midweight merino base layer", "/blog/base-layer-mistakes", "base layer"], ["merino base layers common mistakes", "/blog/base-layer-mistakes", "base layer"],
  ["how to wash merino wool", "/blog/base-layer-mistakes", "base layer"], ["how to wash merino wool at home", "/blog/base-layer-mistakes", "How to wash merino wool?"], ["what do you need to wash merino wool", "/blog/camping-mug-repair", "How to wash merino wool?"],
  ["camping hammock comparison", "/guides/camping-hammock-sizes", "camping hammock"], ["camping hammock for winter", "/guides/camping-hammock-sizes", "camping hammock"], ["rated camping hammock 2026 rated camping hammock 2026", "/guides/camping-hammock-sizes", "top rated camping hammock 2026"],
  ["fuel canister for women tips", "/blog/fuel-canister-mistakes", "fuel canister for women"], ["goal repair kit for men", "/blog/repair-kit-mistakes", "repair kit for men"], ["cooler for men checklist", "/blog/cooler-mistakes", "cooler for men"],
  ["how to start a campfire comparison", "/blog/start-a-campfire", "how to start a campfire"], ["how to start a campfire for free", "/blog/start-a-campfire", "how to start a campfire"],
  ["sleeping pad r value chart tips", "/guides/sleeping-pad-r-value", "sleeping pad r value chart"], ["sleeping pad r value chart for beginners", "/guides/sleeping-pad-r-value", "sleeping pad r value chart"],
  ["ultralight backpack comparison", "/gear/reviews/hiking-backpack", "ultralight backpack"], ["ultralight backpack for women", "/gear/ultralight-backpacks", "ultralight backpack"], ["base weight backpacking", "/gear/reviews/hiking-backpack", "backpacking food ideas"],
  ["example student discount 2026", null, "example student discount"], ["lightweight example.com", "/brands/sample-brand-8", "example.com"], ["trekking poles for beginners", "/blog/trekking-poles-repair", "trekking poles"], ["trekking poles for winter", "/blog/trekking-poles-repair", "trekking poles"],
];

describe("Content ideas", () => {
  it("each cover one subject, on the page that fits it best, with a natural title", () => {
    const ideas = ideasFor(SAVED), find = (query: string) => ideas.find((o) => o.queries.includes(query));
    assert.deepEqual(ideas.map((o) => [o.title, o.type, o.url && o.url.replace(SITE, ""), o.queries.length]), [
      ["Merino base layers compared, with mistakes to avoid", "section", "/blog/base-layer-mistakes", 4], ["How to wash merino wool: a step-by-step guide", "article", null, 3], ["Ultralight backpacks compared: how to choose", "section", "/gear/ultralight-backpacks", 3],
      ["Camping hammocks compared: how to choose", "section", "/guides/camping-hammock-sizes", 2], ["Ways to start a campfire, compared", "section", "/blog/start-a-campfire", 2], ["Sleeping pad R-value, explained", "section", "/guides/sleeping-pad-r-value", 2],
    ]);
    // Unclear searches, ones for the brand itself, and ones a page that wasn't offered already covers.
    for (const query of ["fuel canister for women tips", "goal repair kit for men", "cooler for men checklist", "rated camping hammock 2026 rated camping hammock 2026", "example student discount 2026", "lightweight example.com", "trekking poles for beginners"]) assert.equal(find(query), undefined, query);
    for (const o of ideas) {
      assert.doesNotMatch(o.title, /^Add a|\b(?:goal|reviews|20\d\d)\b/, o.title);
      assert.ok(!repeats(o.title.replace(/[:,]/g, "")), o.title);
      assert.equal(o.queries.length, new Set(o.queries).size);
    }
  });
  it("never put leftover subjects together, however many there are", () => {
    const things = ["camp chair", "yoga mat", "bike helmet", "office desk", "desk lamp", "coffee grinder", "garden hose", "rain barrel", "dog harness", "cat tower", "piano bench", "guitar stand", "baby monitor", "car seat cover", "phone case", "laptop sleeve", "air fryer", "rice cooker", "wall clock", "picture frame", "shower curtain"];
    const rows = things.flatMap((t, i): Row[] => [`best ${t}`, `how to choose a ${t}`, `${t} comparison`, ...(i < 9 ? [`${t} mistakes`] : [])].map((q) => [q, null, t]));
    assert.ok(rows.length > BATCH_QUERIES && things.length > MAX_OPPORTUNITIES);
    const ideas = ideasFor(rows, "shop.example");
    assert.equal(ideas.length, MAX_OPPORTUNITIES);
    for (const o of ideas) {
      const about = new Set(o.queries.map((q) => things.find((t) => q.includes(t))));
      assert.equal(about.size, 1, `${o.title}: ${o.queries.join(" | ")}`);
      assert.ok(o.title.toLowerCase().includes([...about][0]!), o.title);
    }
  });
  it("become one idea when several batches find the same subject", () => {
    const rows: Row[] = Array.from({ length: BATCH_QUERIES - 1 }, (_, i) => [`sleeping pad r value chart tips ${i}`, null, ""]);
    const ideas = ideasFor([["camping hammock comparison", "/guides/camping-hammock-sizes", "camping hammock"], ...rows, ["camping hammock for winter", "/guides/camping-hammock-sizes", "camping hammock"], ["camping hammock mistakes", "/blog/camping-hammock-mistakes", "camping hammock"]]).filter((o) => /hammock/i.test(o.title));
    assert.deepEqual(ideas.map((o) => [o.title, o.url, o.queries.length]), [["Camping hammocks compared, with mistakes to avoid", `${SITE}/guides/camping-hammock-sizes`, 3]]);
  });
  it("name pages by their title or address, never by the prompt's own codes", () => {
    const data = plan(SAVED)[0], reply = fanoutGroups(batchMessages("example.com", data)[1].content);
    assert.ok(reply.opportunities.some((o) => /^P\d+$/.test(o.page ?? "")), "it still gives the app the code");
    const own = ideasFor(SAVED).filter((o) => o.url), title = (url: string) => pagesOf("example.com").find((p) => SITE + p.path === url)!.title.replace(/:.*$/, "");
    for (const o of own) assert.ok(o.why.includes(`Your page “${title(o.url!)}”`), o.why);
    const other = ideasFor([["best camp chair", "/camp-chair-guide", "camp chair"], ["camp chair comparison", "/camp-chair-guide", "camp chair"]].map(([q, p, k]): Row => [q, p, k]), "example.com");
    assert.ok(other[0].why.includes("Your page /camp-chair-guide "), other[0].why);
    assert.deepEqual([...codeMistakes(reply), ...codeMistakes(fanoutMerged(mergeMessages("example.com", [...own, ...own])[1].content))], []);
    // The check that runs on every reply in these tests does find them.
    assert.equal(codeMistakes({ why: "Your page P10 mentions the subject." }).length, 1);
    assert.deepEqual(codeMistakes({ page: "P10", from: ["C1", "C7"], text: "Open https://example.com/P10 in 2026." }), []);
  });
  it("know what a search is about, and whether its words suit it", () => {
    for (const [search, core] of [["top rated camping hammock 2026", "camping hammock"], ["compact sun hoodie reviews", "sun hoodie"], ["best bivy sack brands", "bivy sack"], ["best tent for rain", "tent for rain"], ["how to choose a sleeping pad", "sleeping pad"], ["how to pack a backpack", "how to pack a backpack"], ["trekking poles for snow", "trekking poles for snow"]]) assert.equal(coreOf(search), core);
    for (const search of ["trail running shoes for women", "best hiking packs for women", "rain jacket for men"]) assert.ok(suits(search), search);
    for (const search of ["fuel canister for women", "cooler for men tips", "repair kit for men"]) assert.ok(!suits(search), search);
  });
  it("sends nothing anywhere", () => assert.deepEqual(missed(), []));
});
