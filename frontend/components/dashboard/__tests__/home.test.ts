// The AI home's arithmetic and wording (components/dashboard/home.ts): the hand-off URL to AI chat
// and its length limits, what Enter does, the six capability prompts, how a card fills the box and
// what a property switch does to it, the arrow-and-sign of an insight's change (position the other
// way up), the sparkline's words, the card order, the date line, the polling schedule (partial
// cards, time out of view, checking back after a failure) and which state of the ticker every
// answer lands in.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InsightCard, InsightsResponse } from "@/lib/gsc/insights/types";
import {
  CAPABILITIES,
  DEFAULT_FAILURE,
  ERROR_RECHECK_MS,
  ERROR_RECHECKS,
  HANDOFF_LIMIT,
  HANDOFF_MAX_CHARS,
  SLOW_MESSAGE,
  afterStatusCheck,
  boxAfterSwitch,
  brainState,
  causeLabel,
  changeParts,
  changeView,
  dayLabel,
  enterIntent,
  errorRecheckDelay,
  fillPrompt,
  firstName,
  handoffHref,
  handoffProblem,
  inViewClock,
  pollDelay,
  propertyName,
  shouldPoll,
  showCoverage,
  sortCards,
  sparkLabel,
  stageLabel,
  staleSite,
  tickerView,
  tooLongToHandOff,
  wellFormed,
  type BoxFill,
} from "../home";

const card = (kind: InsightCard["kind"], extra: Partial<InsightCard> = {}): InsightCard => ({
  kind,
  subject: `${kind} subject`,
  askPrompt: `ask about ${kind}`,
  ...extra,
});

const response = (status: InsightsResponse["status"], cards: InsightCard[] = [], extra: Partial<InsightsResponse> = {}): InsightsResponse => ({
  status,
  property: "sc-domain:kelmio.example",
  dataThrough: "2026-10-02",
  computedAt: "2026-10-06T08:00:00.000Z",
  cards,
  ...extra,
});

describe("handoffHref", () => {
  it("hands the trimmed prompt to AI chat, encoded, marked as from the dashboard", () => {
    const href = handoffHref("  Why did clicks drop on /blog/seo-tools?\nFix & explain  ");
    assert.equal(href, `/ai/chat?q=${encodeURIComponent("Why did clicks drop on /blog/seo-tools?\nFix & explain")}&from=dashboard`);
    const url = new URL(href!, "http://x");
    assert.equal(url.pathname, "/ai/chat");
    assert.equal(url.searchParams.get("q"), "Why did clicks drop on /blog/seo-tools?\nFix & explain");
    assert.equal(url.searchParams.get("from"), "dashboard");
  });

  it("has nothing to hand over for an empty or blank box", () => {
    assert.equal(handoffHref(""), null);
    assert.equal(handoffHref(" \n\t "), null);
    assert.equal(tooLongToHandOff("   "), false, "blank is not 'too long'");
  });

  it("refuses more than AI chat takes in one message, which would arrive cut short", () => {
    // The chat page slices a hand-off to 4,000 characters (its Composer's limit): 4,300 characters
    // of prose fit the URL easily and used to arrive with their last 300 missing, unannounced.
    assert.equal(HANDOFF_MAX_CHARS, 4000);
    assert.equal(handoffHref("a".repeat(HANDOFF_MAX_CHARS)), `/ai/chat?q=${"a".repeat(HANDOFF_MAX_CHARS)}&from=dashboard`);
    assert.equal(handoffHref("a".repeat(HANDOFF_MAX_CHARS + 1)), null);
    assert.equal(handoffProblem("a".repeat(HANDOFF_MAX_CHARS + 1)), "chars");
    assert.equal(handoffProblem("word ".repeat(860)), "chars", "4,300 characters of prose");
    assert.equal(tooLongToHandOff("a".repeat(HANDOFF_MAX_CHARS + 1)), true);
    // Counted after trimming, as the hand-off itself is.
    assert.ok(handoffHref(`  ${"a".repeat(HANDOFF_MAX_CHARS)}\n\n`));
    assert.equal(handoffProblem(`  ${"a".repeat(HANDOFF_MAX_CHARS)}  `), null);
  });

  it("refuses a prompt whose encoded form would push the request past the header limit", () => {
    // Non-Latin text grows nine times: 700 characters of Hindi is already over, though AI chat
    // itself would take it (pasting it there works, which the box says).
    assert.equal(handoffHref("ह".repeat(700)), null);
    assert.equal(handoffProblem("ह".repeat(700)), "encoded");
    assert.ok(handoffHref("ह".repeat(600)));
    // Three bytes per "%": 2,001 of them are within the character limit but over the encoded one.
    assert.equal(encodeURIComponent("%".repeat(2001)).length > HANDOFF_LIMIT, true);
    assert.equal(handoffProblem("%".repeat(2001)), "encoded");
    assert.equal(handoffProblem("%".repeat(2000)), null);
    assert.equal(handoffProblem(""), null);
  });

  it("never throws on a lone surrogate, which a slice through an emoji leaves behind", () => {
    const clipped = "Why did “best 🚀".slice(0, -1); // the rocket's high half, alone
    assert.throws(() => encodeURIComponent(clipped), URIError, "what used to take the dashboard down");
    const href = handoffHref(`Ask about ${clipped}`);
    assert.ok(href, "handed over");
    assert.equal(new URL(href!, "http://x").searchParams.get("q"), "Ask about Why did “best \uFFFD");
    assert.equal(tooLongToHandOff(clipped), false);
    assert.equal(tooLongToHandOff("\uDC00 low half first"), false);
  });

  it("mends only the lone halves: whole emoji and plain text stay as they are", () => {
    assert.equal(wellFormed("ok 🚀 fine"), "ok 🚀 fine");
    assert.equal(wellFormed("a\uD83Db"), "a\uFFFDb");
    assert.equal(wellFormed("a\uDE80b"), "a\uFFFDb");
    assert.equal(wellFormed("\uD83D"), "\uFFFD");
    assert.equal(wellFormed("x".repeat(3) + "\uD83D\uD83D\uDE80"), "xxx\uFFFD🚀", "a lone high half before a whole pair");
  });
});

describe("filling the box", () => {
  it("fills an empty box, and replaces only a card's own untouched words", () => {
    assert.deepEqual(fillPrompt("", null, "Make an llms.txt for kelmio.example."), { value: "Make an llms.txt for kelmio.example.", replaced: true });
    assert.deepEqual(fillPrompt("  \n", null, "B"), { value: "B", replaced: true }, "blank counts as empty");
    assert.deepEqual(fillPrompt("A", "A", "B"), { value: "B", replaced: true }, "the last card's words, untouched");
  });

  it("keeps what the user wrote and puts the card's words on a line after it", () => {
    const brief = "Client wants the audit before Friday.\nFocus on the blog.\n\n";
    assert.deepEqual(fillPrompt(brief, null, "Which keywords is kelmio.example losing clicks on?"), {
      value: "Client wants the audit before Friday.\nFocus on the blog.\nWhich keywords is kelmio.example losing clicks on?",
      replaced: false,
    });
    // An edited card prompt is the user's now: a second card adds to it.
    assert.deepEqual(fillPrompt("Write a content brief for kelmio.example about: link building", "Write a content brief for kelmio.example about: ", "X"), {
      value: "Write a content brief for kelmio.example about: link building\nX",
      replaced: false,
    });
  });
});

describe("a property switch and the box", () => {
  const audit = CAPABILITIES.find((c) => c.id === "audit-pdf")!;
  const kelmio = { siteUrl: "sc-domain:kelmio.example", site: "kelmio.example" };
  const quiet = { siteUrl: "sc-domain:quiet.example", site: "quiet.example" };
  const cardFill = (site: typeof kelmio): BoxFill => ({ text: audit.prompt(site.site), siteUrl: site.siteUrl, rebuild: audit.prompt });

  it("writes an untouched capability prompt again for the new property", () => {
    const fill = cardFill(kelmio);
    const next = boxAfterSwitch(fill.text, fill, quiet);
    assert.equal(next.prompt, "Audit quiet.example and make a client PDF report from the results.");
    assert.ok(!next.prompt.includes("kelmio"), "no trace of the old site");
    assert.equal(next.fill?.siteUrl, quiet.siteUrl);
    assert.equal(next.fill?.text, next.prompt, "still untouched, so a second switch rewrites it again");
    assert.equal(boxAfterSwitch(next.prompt, next.fill, { siteUrl: "", site: null }).prompt, audit.prompt(null), "no property: the open form");
  });

  it("empties an untouched insight prompt, which quotes the old property's numbers", () => {
    const fill: BoxFill = { text: "Why did “seo tools” lose clicks on kelmio.example? Data: 79 → 6", siteUrl: kelmio.siteUrl };
    assert.deepEqual(boxAfterSwitch(fill.text, fill, quiet), { prompt: "", fill: null });
  });

  it("leaves words the user wrote or changed alone", () => {
    const fill = cardFill(kelmio);
    const edited = `${fill.text} Use the blue logo.`;
    assert.deepEqual(boxAfterSwitch(edited, fill, quiet), { prompt: edited, fill: null });
    assert.deepEqual(boxAfterSwitch("my own words", null, quiet), { prompt: "my own words", fill: null });
    assert.deepEqual(boxAfterSwitch(fill.text, fill, kelmio), { prompt: fill.text, fill }, "same property: nothing to do");
  });

  it("warns while the words still name the property they were written for", () => {
    const edited = "Audit kelmio.example and make a client PDF report. Use the blue logo.";
    assert.equal(staleSite(edited, kelmio, quiet), "kelmio.example");
    assert.equal(staleSite(edited.replace("kelmio.example", "KELMIO.EXAMPLE"), kelmio, quiet), "kelmio.example", "whatever the case");
    assert.equal(staleSite("Audit quiet.example please", kelmio, quiet), null, "the user fixed the name");
    assert.equal(staleSite(edited, kelmio, kelmio), null, "the header is back on it");
    assert.equal(staleSite("Why did traffic drop?", kelmio, quiet), null, "names no property");
    assert.equal(staleSite(edited, null, quiet), null);
    assert.equal(staleSite(edited, { siteUrl: "", site: null }, quiet), null);
  });
});

describe("enterIntent", () => {
  it("Enter sends, Shift+Enter is a new line, other keys are not its business", () => {
    assert.equal(enterIntent({ key: "Enter", shiftKey: false }), "send");
    assert.equal(enterIntent({ key: "Enter", shiftKey: true }), "newline");
    assert.equal(enterIntent({ key: "a", shiftKey: false }), null);
    assert.equal(enterIntent({ key: "Tab", shiftKey: true }), null);
  });

  it("never sends while an input method is still composing", () => {
    assert.equal(enterIntent({ key: "Enter", shiftKey: false, isComposing: true }), null);
    assert.equal(enterIntent({ key: "Enter", shiftKey: false, keyCode: 229 }), null);
  });
});

describe("the user and the property", () => {
  it("greets by first name, and by nothing when there is no name", () => {
    assert.equal(firstName("Alex Morgan"), "Alex");
    assert.equal(firstName("  Asha  "), "Asha");
    assert.equal(firstName(""), null);
    assert.equal(firstName(undefined), null);
    assert.equal(firstName("alex@kelmio.example"), null, "an address is not a name");
  });

  it("names the property as the header does", () => {
    assert.equal(propertyName({ siteUrl: "sc-domain:kelmio.example" }), "kelmio.example");
    assert.equal(propertyName({ siteUrl: "https://harborlane.example/", displayName: "harborlane.example" }), "harborlane.example");
    assert.equal(propertyName({ siteUrl: "https://a.com/", displayName: "  " }), "a.com");
    assert.equal(propertyName(null), null);
  });

  it("says Brain on only when chat's Memory is on and the database is up", () => {
    assert.equal(brainState(null, true), "on", "Memory is on unless turned off");
    assert.equal(brainState("1", true), "on");
    assert.equal(brainState("0", true), "off");
    assert.equal(brainState("0", null), "off", "turned off is known before the database answers");
    assert.equal(brainState(null, false), "off");
    assert.equal(brainState(null, null), null, "unknown until the database answers");
  });
});

describe("capability cards", () => {
  it("are the six jobs, in order, verb first", () => {
    assert.deepEqual(
      CAPABILITIES.map((c) => c.title),
      [
        "Audit my site and make a client PDF",
        "Find keywords I'm losing",
        "Write a content brief",
        "Build a carousel",
        "Check pages Google hasn't indexed",
        "Make llms.txt",
      ],
    );
    assert.equal(new Set(CAPABILITIES.map((c) => c.id)).size, 6);
    for (const c of CAPABILITIES) assert.ok(c.detail.length > 0 && c.detail.length <= 60, `${c.id}: one short line`);
  });

  it("write the property into the prompt, and still read without one", () => {
    for (const c of CAPABILITIES) {
      const withSite = c.prompt("kelmio.example");
      const without = c.prompt(null);
      assert.ok(withSite.trim().length > 10 && without.trim().length > 10, c.id);
      assert.ok(!without.includes("null") && !without.includes("undefined"), `${c.id}: ${without}`);
      if (c.id !== "carousel") assert.ok(withSite.includes("kelmio.example"), `${c.id} names the property`);
    }
  });

  it("leave the caret after a colon where the user's topic goes", () => {
    const byId = Object.fromEntries(CAPABILITIES.map((c) => [c.id, c]));
    assert.equal(byId["content-brief"].prompt("kelmio.example"), "Write a content brief for kelmio.example about: ");
    assert.equal(byId.carousel.prompt("kelmio.example"), "Build an Instagram carousel about: ");
    assert.equal(byId["audit-pdf"].prompt("kelmio.example"), "Audit kelmio.example and make a client PDF report from the results.");
    // Each fits through the hand-off, so a filled box can always be sent.
    for (const c of CAPABILITIES) assert.ok(handoffHref(c.prompt("a-very-long-property-name.example.com")));
  });
});

describe("changeView", () => {
  it("clicks down is a down arrow, a minus sign and bad news", () => {
    assert.deepEqual(changeView("declining", { metric: "clicks", from: 79, to: 6, text: "79 → 6 clicks" }), {
      direction: "down",
      good: false,
      delta: "−73",
      label: "down 73 clicks",
    });
  });

  it("clicks up is an up arrow, a plus sign and good news", () => {
    assert.deepEqual(changeView("increasing", { metric: "clicks", from: 5, to: 48, text: "5 → 48 clicks" }), {
      direction: "up",
      good: true,
      delta: "+43",
      label: "up 43 clicks",
    });
  });

  it("position is the other way up: a bigger number dropped down the results", () => {
    assert.deepEqual(changeView("declining", { metric: "position", from: 3.1, to: 7.4, text: "pos 3.1 → 7.4" }), {
      direction: "down",
      good: false,
      delta: "−4.3",
      label: "dropped 4.3 places",
    });
    assert.deepEqual(changeView("increasing", { metric: "position", from: 9.8, to: 4.2, text: "pos 9.8 → 4.2" }), {
      direction: "up",
      good: true,
      delta: "+5.6",
      label: "moved up 5.6 places",
    });
  });

  it("more pages not indexed is bad news, fewer is good", () => {
    assert.equal(changeView("not_indexed", { metric: "pages", from: 1, to: 3, text: "1 → 3 pages" })?.good, false);
    assert.equal(changeView("not_indexed", { metric: "pages", from: 3, to: 1, text: "3 → 1 pages" })?.good, true);
  });

  it("something new has nothing to compare with, and no change says so", () => {
    assert.deepEqual(changeView("new_keyword", { metric: "impressions", from: null, to: 120, text: "first seen 2 Oct" }), {
      direction: "new",
      good: null,
      delta: null,
      label: "new",
    });
    assert.equal(changeView("increasing", { metric: "clicks", from: 12, to: 12, text: "12 → 12 clicks" })?.direction, "flat");
    assert.equal(changeView("declining", { metric: "position", from: 4.21, to: 4.24, text: "" })?.direction, "flat", "rounds before it calls a move");
    assert.equal(changeView("declining", undefined), null);
  });

  it("puts no New badge on the not-indexed count, which is new by definition", () => {
    assert.equal(changeView("not_indexed", { metric: "pages", from: null, to: 2, text: "2 new pages not indexed" }), null);
  });

  it("writes thousands with separators", () => {
    assert.equal(changeView("increasing", { metric: "impressions", from: 1000, to: 13500, text: "" })?.delta, "+12,500");
  });
});

describe("card wording", () => {
  it("splits the engine's change text at its own separators: the change, then the other facts", () => {
    assert.deepEqual(changeParts("79 → 6 clicks · pos 3.1 → 7.4"), { head: "79 → 6 clicks", rest: "pos 3.1 → 7.4" });
    assert.deepEqual(changeParts("142 impressions · pos 11.6 · first seen 20 Sep"), {
      head: "142 impressions",
      rest: "pos 11.6 · first seen 20 Sep",
    });
    assert.deepEqual(changeParts("2 new pages not indexed"), { head: "2 new pages not indexed", rest: "" });
    assert.equal(changeParts(""), null);
    assert.equal(changeParts(undefined), null);
  });

  it("quotes Google's verdict once: not again when the line already says it", () => {
    const state = "Discovered - currently not indexed";
    assert.equal(showCoverage({ coverageState: state, line: `Google says: ${state}.` }), false, "the engine's plain line");
    assert.equal(showCoverage({ coverageState: state, line: "Two new guides wait for Google's first crawl." }), true, "an AI line");
    assert.equal(showCoverage({ coverageState: state }), true);
    assert.equal(showCoverage({ line: "x" }), false);
  });

  it("reads the sparkline out with the metric, the span and the change", () => {
    const series = Array.from({ length: 56 }, (_, i) => 56 - i);
    assert.equal(
      sparkLabel(card("declining", { series, seriesMetric: "clicks", change: { metric: "clicks", from: 79, to: 6, text: "79 → 6 clicks" } })),
      "Clicks per day over 56 days: 79 → 6 clicks",
    );
    assert.equal(
      sparkLabel(card("declining", { series, seriesMetric: "position", change: { metric: "position", from: 3.1, to: 7.4, text: "pos 3.1 → 7.4" } })),
      "Average position per day over 56 days (lower is better): pos 3.1 → 7.4",
    );
    assert.equal(
      sparkLabel(card("new_keyword", { change: { metric: "impressions", from: null, to: 120, text: "first seen 2 Oct" } })),
      "No history yet: first seen 2 Oct",
    );
    assert.equal(sparkLabel(card("new_page", { series: [4] })), "No history yet");
    assert.equal(sparkLabel(card("not_indexed", { series: [1, 2, 3], seriesMetric: "count" })), "Pages not indexed per day over 3 days");
  });

  it("names the cause in a few words, the right way round", () => {
    assert.equal(causeLabel("declining", "ranking"), "Ranking dropped");
    assert.equal(causeLabel("increasing", "ranking"), "Ranking rose");
    assert.equal(causeLabel("declining", "demand"), "Fewer searches");
    assert.equal(causeLabel("increasing", "ctr"), "More clicks per view");
    assert.equal(causeLabel("declining", "mixed"), "Several causes");
    assert.equal(causeLabel("declining", undefined), null);
  });

  it("shows the day the data runs to as a calendar day", () => {
    assert.equal(dayLabel("2026-10-02"), "2 Oct 2026");
    assert.equal(dayLabel("2026-01-31"), "31 Jan 2026");
    assert.equal(dayLabel("2026-02-30"), null, "not a day");
    assert.equal(dayLabel(null), null);
    assert.equal(dayLabel("2 Oct"), null);
  });

  it("orders the cards declining, increasing, new keyword, new page, not indexed, research", () => {
    const shuffled = [card("research"), card("new_page"), card("increasing"), card("not_indexed"), card("declining"), card("new_keyword")];
    assert.deepEqual(
      sortCards(shuffled).map((c) => c.kind),
      ["declining", "increasing", "new_keyword", "new_page", "not_indexed", "research"],
    );
    const two = [card("increasing", { subject: "b" }), card("declining"), card("increasing", { subject: "a" })];
    assert.deepEqual(sortCards(two).map((c) => c.subject), ["declining subject", "b", "a"], "two of a kind keep the server's order");
    assert.equal(shuffled[0].kind, "research", "the input is left alone");
  });

  it("names each recompute stage", () => {
    assert.equal(stageLabel("series"), "Drawing the trend lines");
    assert.equal(stageLabel(null), null);
  });
});

describe("polling", () => {
  it("polls while computing or stale, and stops on everything else", () => {
    assert.equal(shouldPoll("computing"), true);
    assert.equal(shouldPoll("stale"), true);
    for (const s of ["ready", "error", "demo", "no_property", "not_connected"] as const) assert.equal(shouldPoll(s), false, s);
    assert.equal(shouldPoll(undefined), false);
  });

  it("checks every 2 s, then every 5 s after half a minute, and gives up at five minutes", () => {
    assert.equal(pollDelay(0), 2000);
    assert.equal(pollDelay(29_999), 2000);
    assert.equal(pollDelay(30_000), 5000);
    assert.equal(pollDelay(299_999), 5000);
    assert.equal(pollDelay(300_000), null);
  });

  it("counts only time the window was in view against the five minutes", () => {
    let t = 1_000_000;
    const clock = inViewClock(false, () => t);
    t += 20_000;
    clock.hide();
    t += 10 * 60_000; // ten minutes in another app
    assert.equal(clock.elapsed(), 20_000, "frozen while hidden");
    clock.hide(); // a second hidden event changes nothing
    t += 60_000;
    clock.show();
    assert.equal(clock.elapsed(), 20_000);
    assert.notEqual(pollDelay(clock.elapsed()), null, "back to a check, not to 'taking longer than usual'");
    t += 5_000;
    clock.show(); // shown twice
    assert.equal(clock.elapsed(), 25_000);
    let u = 0;
    const startedHidden = inViewClock(true, () => u);
    u += 9 * 60_000;
    assert.equal(startedHidden.elapsed(), 0, "opened in the background");
    startedHidden.show();
    u += 1000;
    assert.equal(startedHidden.elapsed(), 1000);
  });

  it("shows a first computation's cards as soon as a status check carries them", () => {
    const first = response("computing", [], { dataThrough: null, computedAt: null, stage: "dataset" });
    const partial = response("stale", [card("declining"), card("increasing"), card("research")], { stage: "narration" });
    const shown = afterStatusCheck({ data: first, provisional: false }, partial);
    assert.equal(shown.data, partial);
    assert.equal(shown.provisional, true);
    const view = tickerView({ propertiesLoading: false, connected: true, siteUrl: "sc-domain:kelmio.example", response: shown.data, loading: false, failed: null, slow: false });
    assert.equal(view.view === "cards" && view.updating, true, "the cards, marked Updating…");
    assert.equal(view.view === "cards" && view.cards.length, 3);
    // Later stages fill the same cards in.
    const withLines = response("stale", [card("declining", { series: [1, 2] }), card("increasing"), card("research")], { stage: "narration" });
    assert.equal(afterStatusCheck(shown, withLines).data, withLines);
    // A check with nothing in it yet changes nothing.
    assert.deepEqual(afterStatusCheck({ data: first, provisional: false }, response("computing", [], { stage: "cards" })), { data: first, provisional: false });
  });

  it("keeps cards stored before the recompute until it ends, so nothing flickers", () => {
    const stored = response("stale", [card("declining", { subject: "old" })]);
    const shown = { data: stored, provisional: false };
    assert.deepEqual(afterStatusCheck(shown, response("stale", [card("declining", { subject: "half-made" })])), shown);
  });

  it("checks back just after the engine's ten-minute wait, three times at most", () => {
    assert.ok(ERROR_RECHECK_MS > 10 * 60_000, "never inside the engine's wait, where it only gets the error back");
    assert.equal(ERROR_RECHECKS, 3);
    assert.equal(errorRecheckDelay(0), ERROR_RECHECK_MS);
    assert.equal(errorRecheckDelay(2), ERROR_RECHECK_MS);
    assert.equal(errorRecheckDelay(3), null);
  });
});

describe("tickerView", () => {
  const base = { propertiesLoading: false, connected: true, siteUrl: "sc-domain:kelmio.example", response: null, loading: false, failed: null, slow: false };
  const cards = [card("research"), card("declining")];

  it("waits for the property list, then asks for a connection or a property", () => {
    assert.deepEqual(tickerView({ ...base, propertiesLoading: true }), { view: "loading" });
    assert.deepEqual(tickerView({ ...base, siteUrl: null, connected: false }), { view: "connect", message: null });
    assert.deepEqual(tickerView({ ...base, siteUrl: null }), { view: "choose" });
  });

  it("loads, then fails in plain words with nothing to show", () => {
    assert.deepEqual(tickerView({ ...base, loading: true }), { view: "loading" });
    assert.deepEqual(tickerView({ ...base, failed: "Couldn't reach the insights service." }), {
      view: "failed",
      message: "Couldn't reach the insights service.",
      cards: [],
      cause: "offline",
    });
    assert.deepEqual(tickerView({ ...base, loading: true, failed: "x" }), { view: "loading" }, "a retry in flight shows loading");
  });

  it("shows ready cards in order, and says when nothing moved", () => {
    const v = tickerView({ ...base, response: response("ready", cards) });
    assert.equal(v.view, "cards");
    assert.deepEqual(v.view === "cards" && v.cards.map((c) => c.kind), ["declining", "research"]);
    assert.equal(v.view === "cards" && v.updating, false);
    assert.deepEqual(tickerView({ ...base, response: response("ready") }), { view: "quiet", research: null });
  });

  it("reads a lone research card (the engine always sends one) as nothing moved, with that suggestion", () => {
    const research = card("research", { subject: "Check the titles of the guides" });
    assert.deepEqual(tickerView({ ...base, response: response("ready", [research]) }), { view: "quiet", research });
    const stale = tickerView({ ...base, response: response("stale", [research]) });
    assert.equal(stale.view, "cards", "while it updates, the stored card stays as it is");
  });

  it("keeps stale cards on screen while they update, placeholders only for a first computation", () => {
    const stale = tickerView({ ...base, response: response("stale", cards) });
    assert.equal(stale.view === "cards" && stale.updating, true);
    assert.deepEqual(tickerView({ ...base, response: response("computing", [], { dataThrough: null }) }), { view: "computing" });
    assert.deepEqual(tickerView({ ...base, response: response("stale") }), { view: "computing" });
  });

  it("stops claiming to update once polling gives up", () => {
    assert.deepEqual(tickerView({ ...base, slow: true, response: response("computing") }), { view: "failed", message: SLOW_MESSAGE, cards: [], cause: "slow" });
    const stale = tickerView({ ...base, slow: true, response: response("stale", cards) });
    assert.equal(stale.view === "cards" && stale.updating, false);
  });

  it("follows the server on demo, not connected, no property and error", () => {
    assert.deepEqual(tickerView({ ...base, response: response("demo", cards) }), { view: "demo" }, "demo cards are never shown");
    assert.deepEqual(tickerView({ ...base, response: response("not_connected", [], { message: "Reconnect Google" }) }), {
      view: "connect",
      message: "Reconnect Google",
    });
    assert.deepEqual(tickerView({ ...base, response: response("no_property") }), { view: "choose" });
    const err = tickerView({ ...base, response: response("error", cards, { message: "Search Console said 503." }) });
    assert.equal(err.view, "failed");
    assert.equal(err.view === "failed" && err.message, "Search Console said 503.");
    assert.equal(err.view === "failed" && err.cards.length, 2, "the previous cards still show under the error");
    assert.equal(err.view === "failed" && err.cause, "engine", "not one a button can fix during the engine's wait");
    const bare = tickerView({ ...base, response: response("error") });
    assert.equal(bare.view === "failed" && bare.message, DEFAULT_FAILURE);
  });

  it("keeps the cards it has when a later check fails", () => {
    const v = tickerView({ ...base, response: response("ready", cards), failed: "Couldn't reach the insights service." });
    assert.equal(v.view, "failed");
    assert.equal(v.view === "failed" && v.cards.length, 2);
    assert.equal(v.view === "failed" && v.cause, "offline");
  });
});
