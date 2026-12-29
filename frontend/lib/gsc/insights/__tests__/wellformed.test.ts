// Text the insights engine stores is text Postgres accepts. gsc_insights.cards and .narrative are
// jsonb, and two things fail the whole row there: a lone half of a UTF-16 surrogate pair ("invalid
// input syntax for type json") and a NUL ("unsupported Unicode escape sequence"). quoteSafe and
// displayUrl used to clip with slice, which can cut an emoji in two, so a featured query of 200+
// characters with an emoji at the cut failed every recompute while it stayed featured; checkLine
// kept a NUL from a model's reply. Checked on the clipping itself, on a card built around such a
// query, on an AI line, and by saving the row in this suite's scratch PGlite (and that the same
// database does refuse a lone half and a NUL, so the save is a real check).
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { buildCards, clipText, displayUrl, quoteSafe, type CardInputs } from "../cards";
import { windowsEndingOn } from "../compute";
import { checkLine, narrate } from "../narrate";
import type { InsightCard } from "../types";
import { SITE, fakePlan, noPlan, usePlan } from "./fixtures";

const { pg } = await import("@/lib/db/pg");
const live = await pg();
const { readLatestInsights, saveInsights } = await import("../db");

const ROCKET = "\u{1F680}"; // two UTF-16 units: \ud83d \ude80
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const wellFormed = (s: string) => !LONE.test(s);
const dataThrough = "2026-10-03";

afterEach(() => noPlan());

/** A query whose 199th and 200th UTF-16 units are the two halves of an emoji. */
const featured = `${"best running shoes for flat feet ".repeat(6).slice(0, 198)}${ROCKET} and more words after it`;

describe("clipping never splits a character", () => {
  it("clipText backs off one unit rather than cut a pair", () => {
    assert.equal(clipText(`ab${ROCKET}`, 3), "ab");
    assert.equal(clipText(`ab${ROCKET}`, 4), `ab${ROCKET}`);
    assert.equal(clipText(`ab${ROCKET}c`, 4), `ab${ROCKET}`);
    assert.equal(clipText("abc", 0), "");
    for (let n = 0; n <= 12; n++) {
      const text = `${"x".repeat(n % 3)}${ROCKET.repeat(5)}`;
      for (let max = 0; max <= text.length + 1; max++) {
        const out = clipText(text, max);
        assert.ok(wellFormed(out) && out.length <= max && text.startsWith(out), `${n}/${max}`);
      }
    }
  });

  it("quoteSafe: the emoji at the cut is dropped whole, and the old slice would have split it", () => {
    assert.equal(featured.charCodeAt(198), 0xd83d, "the fixture puts the high half at the cut");
    assert.ok(!wellFormed(`${featured.replace(/\s+/g, " ").trim().slice(0, 199)}…`), "what slice(0, 199) made");
    const out = quoteSafe(featured);
    assert.ok(wellFormed(out), JSON.stringify(out.slice(-5)));
    assert.ok(out.length <= 200 && out.endsWith("feet …"), out.slice(-12));
  });

  it("quoteSafe: whole emoji are kept, NUL and other control characters become spaces, a lone half becomes U+FFFD", () => {
    assert.equal(quoteSafe(`go ${ROCKET} now`), `go ${ROCKET} now`);
    assert.equal(quoteSafe("a\u0000b\u0007c"), "a b c");
    assert.equal(quoteSafe("half \ud83d here"), "half � here");
  });

  it("displayUrl clips an address it cannot parse the same way", () => {
    const url = `not a url ${"x".repeat(148)}${ROCKET}${ROCKET}`;
    assert.equal(url.charCodeAt(158), 0xd83d);
    const out = displayUrl(url, SITE);
    assert.ok(wellFormed(out) && out.length <= 160, JSON.stringify(out.slice(-4)));
  });
});

describe("AI lines", () => {
  it("checkLine strips a NUL and clips a long line on whole characters", () => {
    assert.equal(checkLine("Clicks rose\u0000 to 12 this month.", [12]), "Clicks rose to 12 this month.");
    // 90 mathematical bold letters (letters, not symbols, two units each), no space to trim back to.
    const long = "\u{1D400}".repeat(90);
    const out = checkLine(long, []);
    assert.ok(out && wellFormed(out), JSON.stringify(out?.slice(-3)));
    assert.ok(out!.length <= 160);
  });

  it("a NUL in the model's JSON never reaches the saved lines", async () => {
    usePlan(fakePlan([JSON.stringify({ lines: { new_keyword: "Already 500\u0000 impressions at position 3.0." }, research: "Check\u0000 the page that ranks." })]));
    const out = await narrate("example.com", dataThrough, { new_keyword: 'New keyword: "boots" — 500 impressions, 2 clicks, position 3.0.' });
    assert.equal(out.lines.new_keyword, "Already 500 impressions at position 3.0.");
    assert.equal(out.research, "Check the page that ranks.");
  });

  it("the note for a failed AI call clips the error on whole characters and drops a NUL", async () => {
    // The 120th and 121st units of the message are the two halves of an emoji, where slice(0, 120) cut.
    const message = `${"upstream said: ".repeat(8).slice(0, 119)}${ROCKET} then\u0000 more`;
    assert.equal(message.charCodeAt(119), 0xd83d);
    assert.ok(!wellFormed(message.slice(0, 120)), "what the old slice made");
    usePlan(fakePlan([new Error(message)]));
    const out = await narrate("example.com", dataThrough, { new_keyword: 'New keyword: "boots" — 500 impressions, 2 clicks, position 3.0.' });
    assert.match(out.note ?? "", /^The AI was not available \(upstream said: .*…\)\.$/);
    assert.ok(wellFormed(out.note!) && !out.note!.includes("\u0000"), JSON.stringify(out.note!.slice(-8)));
    usePlan(fakePlan([new Error(`short ${ROCKET}\u0000 failure`)]));
    const whole = await narrate("example.com", dataThrough, { new_keyword: 'New keyword: "boots" — 500 impressions, 2 clicks, position 3.0.' });
    assert.equal(whole.note, `The AI was not available (short ${ROCKET} failure).`, "a short one keeps its emoji");
  });
});

describe("the row Postgres stores", () => {
  const inputs = (key: string): CardInputs => ({
    siteUrl: SITE,
    dataThrough,
    windows: windowsEndingOn(dataThrough),
    declining: [],
    increasing: [],
    newKeywords: [{ key, clicks: 3, impressions: 420, position: 6.2, page: "https://example.com/shoes" }],
    newPages: [],
    notIndexed: null,
  });

  const row = (property: string, cards: InsightCard[], research: string | null = null) => ({
    property,
    dataThrough,
    datasetRev: "1:t",
    computedAt: new Date().toISOString(),
    status: "ready" as const,
    cards,
    narrative: { research, meta: { stage: "done" as const } },
  });

  it("is saved with a featured query that has an emoji at the clip point", async () => {
    assert.ok(live, "PGlite should start in the scratch folder");
    const { cards } = buildCards(inputs(featured));
    const kw = cards.find((c) => c.kind === "new_keyword")!;
    assert.equal(kw.subject, featured, "the subject is the whole query");
    assert.ok(kw.askPrompt.includes("feet …"), "the prompt quotes it clipped");
    for (const c of cards) assert.ok(wellFormed(JSON.stringify(c)) && wellFormed(c.askPrompt) && wellFormed(c.subject), c.kind);
    assert.equal(await saveInsights(row("sc-domain:emoji.example", cards)), true, "Postgres took the row");
    const back = await readLatestInsights("sc-domain:emoji.example");
    assert.equal(back?.cards.find((c) => c.kind === "new_keyword")?.subject, featured);
  });

  it("is refused by the same database with a lone half or a NUL in it", async () => {
    const card: InsightCard = { kind: "research", subject: "x", askPrompt: "y" };
    assert.equal(await saveInsights(row("sc-domain:lone.example", [{ ...card, askPrompt: `${"a".repeat(10)}\ud83d…` }])), false);
    assert.equal(await saveInsights(row("sc-domain:nul.example", [card], "a\u0000b")), false);
  });
});
