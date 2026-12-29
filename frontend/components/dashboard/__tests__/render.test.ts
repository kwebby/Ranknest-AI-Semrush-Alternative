// The dashboard's components rendered to HTML with react-dom/server (no browser): an insight box
// has its kind label, the subject with its full text in a title, the arrow and the sign next to
// the numbers, an inverted sparkline for position (none, and one "New", without history),
// "+ N more" as a link, the AI line and an "Ask AI" button; the research box has no sparkline;
// the skeleton is the same box; the capability cards are six buttons that never submit; the
// prompt box is labelled, starts on one row, says what Enter does, why a prompt can't go and when
// it names a property the header left; the ticker's first-computation and failure states; the
// performance page's tiles print their numbers instead of counting up.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { InsightCard as Insight } from "@/lib/gsc/insights/types";
import { InsightCard, InsightCardSkeleton } from "../InsightCard";
import { CapabilityCards } from "../CapabilityCards";
import { PromptBox } from "../PromptBox";
import { TickerBody } from "../InsightsTicker";
import { TrafficTile } from "../TrafficOverview";

const noop = () => {};
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
/** What is read out: the text without its tags, and without what's hidden from screen readers (site icons). */
const words = (s: string) => s.replace(/<span aria-hidden="true"[^>]*>[^<]*(?:<img[^>]*>)?<\/span>/g, "").replace(/<[^>]+>/g, "");
const count = (s: string, needle: string) => s.split(needle).length - 1;

const declining: Insight = {
  kind: "declining",
  subject: "best seo tools for small agencies in 2026 compared",
  change: { metric: "clicks", from: 79, to: 6, text: "79 → 6 clicks · pos 3.1 → 7.4" },
  cause: "ranking",
  series: Array.from({ length: 56 }, (_, i) => Math.max(0, 80 - i * 1.4)),
  seriesMetric: "clicks",
  more: 80,
  line: "Lost its top-3 spot on 21 Sep; the page title no longer matches the query.",
  href: "/reports/search-trends",
  askPrompt: "Why did “best seo tools” lose clicks on kelmio.example?",
};

describe("InsightCard", () => {
  const out = html(createElement(InsightCard, { card: declining, onAsk: noop }));

  it("labels the kind and names the subject, full text in a title", () => {
    assert.match(out, /aria-label="Declining: best seo tools for small agencies in 2026 compared"/);
    assert.match(out, />Declining</);
    assert.match(out, /<h3 title="best seo tools for small agencies in 2026 compared" class="mt-1.5 truncate/);
  });

  it("puts an arrow and a sign next to the numbers, with the words for screen readers", () => {
    assert.match(out, /lucide-arrow-down/);
    assert.ok(out.includes("−73"), "minus sign and amount");
    assert.match(out, /<span class="sr-only">down 73 clicks<\/span>/);
    assert.ok(out.includes("Ranking dropped"));
  });

  it("puts the change on the arrow's line and the engine's other facts on the next, never one split", () => {
    assert.match(out, /<div title="79 → 6 clicks · pos 3.1 → 7.4" class="min-w-0 flex-1 text-xs leading-4 tabular-nums">/);
    assert.match(out, /<span class="truncate text-ink">79 → 6 clicks<\/span>/);
    assert.match(out, /<p class="truncate[^"]*">pos 3.1 → 7.4<\/p>/);
  });

  it("draws the sparkline with its words, the right way up", () => {
    assert.match(out, /<svg[^>]*role="img"[^>]*aria-label="Clicks per day over 56 days: 79 → 6 clicks · pos 3.1 → 7.4"/);
    assert.match(out, /text-danger/, "bad news paints red");
  });

  it("links + N more to the full list and carries the AI line and Ask AI", () => {
    assert.match(out, /<a [^>]*href="\/reports\/search-trends"[^>]*>\+ 80 more<\/a>/);
    assert.ok(out.includes("Lost its top-3 spot on 21 Sep"));
    assert.match(out, /<button type="button" aria-label="Ask AI about “best seo tools for small agencies in 2026 compared” \(fills the box above\)"/);
    assert.equal(count(out, "<button"), 1, "one action");
  });

  it("flips the sparkline for position and paints good news green", () => {
    const pos: Insight = {
      kind: "increasing",
      subject: "/blog/llms-txt",
      change: { metric: "position", from: 9.8, to: 4.2, text: "pos 9.8 → 4.2" },
      series: [9.8, 9, 7.5, 6, 4.2],
      seriesMetric: "position",
      askPrompt: "x",
    };
    const up = html(createElement(InsightCard, { card: pos, onAsk: noop }));
    assert.match(up, /lucide-arrow-up/);
    assert.ok(up.includes("+5.6"));
    assert.match(up, /moved up 5.6 places/);
    assert.match(up, /text-acc-ink/, "good news paints green");
    // Inverted: the best (lowest) position is drawn at the top, so the last point (4.2) sits high.
    const d = /<path d="(M [^"]+)" fill="none"/.exec(up)?.[1] ?? "";
    const ys = [...d.matchAll(/[ML] [\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
    assert.ok(ys.length === 5 && ys[4] < ys[0], `the line climbs: ${ys.join(",")}`);
    assert.ok(!up.includes("more</"), "no more link without a count");
  });

  it("says New once, and draws no line, for a keyword with no history", () => {
    const fresh: Insight = {
      kind: "new_keyword",
      subject: "llms.txt generator",
      change: { metric: "impressions", from: null, to: 120, text: "first seen 2 Oct" },
      askPrompt: "x",
    };
    const out2 = html(createElement(InsightCard, { card: fresh, onAsk: noop }));
    assert.equal(count(out2, ">New<"), 1);
    assert.ok(!out2.includes('role="img"'), "no sparkline");
    assert.ok(out2.includes("first seen 2 Oct"));
  });

  it("gives research a clamped suggestion, no sparkline, and an Ask AI", () => {
    const research: Insight = {
      kind: "research",
      subject: "Three pages lost clicks after the 21 Sep update; check whether their titles still match the queries.",
      askPrompt: "Research this",
    };
    const out3 = html(createElement(InsightCard, { card: research, onAsk: noop }));
    assert.match(out3, />Research more</);
    assert.match(out3, /<h3 title="Three pages lost clicks[^"]*" class="mt-1.5 line-clamp-3/);
    assert.ok(!out3.includes("<svg role=\"img\""), "no sparkline");
    assert.match(out3, /aria-label="Ask AI about this \(fills the box above\)" class="rn-btn rn-btn-sm"/);
  });

  it("names Google's verdict on the not-indexed box", () => {
    const ni: Insight = {
      kind: "not_indexed",
      subject: "/blog/new-post",
      url: "https://kelmio.example/blog/new-post",
      change: { metric: "pages", from: 1, to: 3, text: "3 new pages not indexed" },
      coverageState: "Discovered - currently not indexed",
      series: [1, 1, 2, 3],
      seriesMetric: "count",
      askPrompt: "x",
    };
    const out4 = html(createElement(InsightCard, { card: ni, onAsk: noop }));
    assert.match(out4, />Not indexed</);
    assert.match(out4, /title="https:\/\/kelmio.example\/blog\/new-post"/, "the full URL in the title");
    assert.ok(out4.includes("Google says: Discovered - currently not indexed"));
    assert.match(out4, /up 2 pages/);
    assert.match(out4, /text-danger/, "more pages not indexed is bad news");
    // The engine's own plain line already quotes Google: say it once, and no "New 2 new pages".
    const plain = html(
      createElement(InsightCard, {
        card: { ...ni, change: { metric: "pages", from: null, to: 2, text: "2 new pages not indexed" }, line: "Google says: Discovered - currently not indexed." },
        onAsk: noop,
      }),
    );
    assert.equal(count(plain, ">Google says"), 1, "once as text (the line also carries it as its title)");
    assert.ok(!plain.includes(">New<"), "no New badge on the not-indexed count");
  });

  it("has a skeleton that is the same box", () => {
    const sk = html(createElement(InsightCardSkeleton));
    const shell = (s: string) => /class="(flex h-full min-h-\[11.375rem\][^"]*)"/.exec(s)?.[1];
    assert.ok(shell(sk), "skeleton shell");
    assert.equal(shell(sk), shell(out), "same classes, same size");
    assert.match(sk, /^<div aria-hidden="true"/);
  });
});

describe("CapabilityCards", () => {
  const out = html(createElement(CapabilityCards, { site: "kelmio.example", onPick: noop }));

  it("are six buttons that never submit a form", () => {
    assert.equal(count(out, '<button type="button"'), 6);
    assert.equal(count(out, "<button"), 6);
    assert.ok(out.includes("What AI chat can do"));
    assert.ok(out.includes("Nothing runs until you send it."));
    for (const t of ["Audit my site and make a client PDF", "Find keywords I&#x27;m losing", "Make llms.txt"]) assert.ok(out.includes(t), t);
  });

  it("put an icon beside each title as its second label", () => {
    assert.equal(out.match(/<svg[^>]*class="lucide lucide-[^"]*"[^>]*aria-hidden="true"/g)?.length, 6);
  });
});

describe("the insights ticker's states", () => {
  const props = { site: "newsite.example", stage: null, onAsk: noop, onRetry: noop };

  it("says a first computation can take up to a minute, not a few seconds", () => {
    const out = html(createElement(TickerBody, { ...props, view: { view: "computing" }, stage: "Finding what moved" }));
    assert.ok(out.includes("The first time can take up to a minute."));
    assert.ok(!out.includes("a few seconds"));
    assert.ok(out.includes("Finding what moved…"));
  });

  it("offers Try again when the request failed, busy while it runs", () => {
    const view = { view: "failed" as const, message: "Couldn't reach the insights service.", cards: [], cause: "offline" as const };
    const out = html(createElement(TickerBody, { ...props, view }));
    assert.match(out, /<button type="button" class="[^"]*">.*Try again<\/button>/);
    const busy = html(createElement(TickerBody, { ...props, view, busy: true }));
    assert.match(busy, /<button type="button" disabled=""/);
    assert.ok(busy.includes("Checking…") && busy.includes("animate-spin motion-reduce:animate-none"));
  });

  it("offers no button the engine's wait would ignore, and says when it checks again", () => {
    const view = { view: "failed" as const, message: "Search Console could not be reached.", cards: [], cause: "engine" as const };
    const at = new Date(2026, 9, 7, 14, 32).getTime();
    const out = html(createElement(TickerBody, { ...props, view, recheckAt: at }));
    assert.ok(!out.includes("<button"), "nothing to press that can't help");
    const time = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    assert.ok(out.includes(`It checks again by itself at ${time}.`), out);
    // Once it has stopped checking by itself, the user can.
    const after = html(createElement(TickerBody, { ...props, view }));
    assert.ok(after.includes("Check again") && !after.includes("by itself"));
  });
});

describe("the performance page's tiles", () => {
  it("print the number, with the change in words for screen readers", () => {
    const out = html(createElement(TrafficTile, { label: "Impressions", src: "GSC", value: 12345.4, delta: -3.21 }));
    assert.match(out, /<div class="text-base font-semibold[^"]*">12,345<\/div>/, "the final number in the first paint");
    assert.ok(out.includes('<span class="sr-only">down </span>3.2%'));
    const empty = html(createElement(TrafficTile, { label: "Organic", src: "GA" }));
    assert.ok(empty.includes("—"));
  });

  it("never count up: nothing on /dashboard/performance imports CountUp or the counting tiles", () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      const src = readFileSync(path.join(dir, file), "utf8");
      assert.ok(!/\bCountUp\b[^\n]*from "@\/components\/charts\/Charts"|import \{[^}]*\bCountUp\b/.test(src), `${file} imports CountUp`);
      assert.ok(!/from "@\/components\/data\/TrafficSources"/.test(src), `${file} uses TrafficSources, whose tiles count up`);
    }
  });
});

describe("PromptBox", () => {
  const out = html(createElement(PromptBox, { value: "", onChange: noop, onSend: noop, placeholder: "Ask anything about kelmio.example" }));

  it("is a labelled one-row textarea that grows to six, with the hint wired to it", () => {
    assert.match(out, /<label for="([^"]+)" class="sr-only">Ask AI chat<\/label><textarea id="\1" rows="1"/);
    assert.match(out, /field-sizing-content max-h-\[calc\(6lh\+1rem\)\]/);
    const hint = /aria-describedby="([^"]+)"/.exec(out)?.[1];
    assert.ok(hint && out.includes(`id="${hint}"`));
    assert.ok(out.includes("Enter sends it to AI chat · Shift+Enter for a new line"));
  });

  it("can't send an empty box, and says so when the text is too long to hand over", () => {
    assert.match(out, /<button type="submit" disabled=""/);
    const long = html(createElement(PromptBox, { value: "x".repeat(4300), onChange: noop, onSend: noop, placeholder: "" }));
    assert.match(long, /aria-invalid="true"/);
    assert.match(long, /<button type="submit" disabled=""/);
    assert.ok(
      long.includes('AI chat takes up to 4,000 characters in one message<span aria-hidden="true">, and this is 4,300</span>. Shorten it'),
      "more than the chat takes, the running count kept out of the screen reader's announcements",
    );
    const encoded = html(createElement(PromptBox, { value: "ह".repeat(700), onChange: noop, onSend: noop, placeholder: "" }));
    assert.ok(encoded.includes("too long to hand over") && encoded.includes("paste it straight into AI chat"), "fits the chat, not the URL");
    assert.match(encoded, /<button type="submit" disabled=""/);
    const ok = html(createElement(PromptBox, { value: "Audit kelmio.example", onChange: noop, onSend: noop, placeholder: "" }));
    assert.ok(!ok.includes('disabled=""'));
    const sending = html(createElement(PromptBox, { value: "Audit kelmio.example", onChange: noop, onSend: noop, placeholder: "", sending: true }));
    assert.ok(sending.includes("Opening…") && sending.includes('disabled=""'));
  });

  it("renders a lone surrogate instead of crashing the page", () => {
    const clipped = "Ask AI about “best 🚀".slice(0, -1);
    const out2 = html(createElement(PromptBox, { value: clipped, onChange: noop, onSend: noop, placeholder: "" }));
    assert.ok(!out2.includes('disabled=""'), "and it can be sent");
  });

  it("warns when the words name the property the header switched away from", () => {
    const value = "Audit kelmio.example and make a client PDF report. Blue logo.";
    const warned = html(createElement(PromptBox, { value, onChange: noop, onSend: noop, placeholder: "", stale: { from: "kelmio.example", to: "quiet.example" } }));
    assert.ok(words(warned).includes("This names kelmio.example, but AI chat will work on quiet.example, the property in the sidebar."));
    assert.match(warned, /aria-live="polite"/);
    assert.ok(!warned.includes('disabled=""'), "a warning, not a block");
    const none = html(createElement(PromptBox, { value, onChange: noop, onSend: noop, placeholder: "", stale: { from: "kelmio.example", to: null } }));
    assert.ok(words(none).includes("no property is selected in the sidebar"));
  });
});
