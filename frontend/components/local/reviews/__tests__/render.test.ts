// The wall's card and the numbers, drawn to HTML from made-up reviews in DataForSEO's documented shape.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`network is off in tests: ${String(url)}`);
}) as typeof fetch;

const { ReviewCard } = await import("../ReviewCard");
const Tabs = await import("../Numbers");
const { Wall } = await import("../Wall");
const { resultOf } = await import("@/lib/local/reviews/parse");
const { mergeTargets } = await import("@/lib/local/reviews/merge");
const { NO_FILTER, applyFilter } = await import("@/lib/local/reviews/filter");
const { resultSample, NOW } = await import("@/lib/local/reviews/__tests__/fixture");
const { replyUrlOf } = await import("@/lib/local/reviews/reply");
const { monthRows } = await import("@/lib/local/reviews/stats");
type PullTarget = import("@/lib/local/reviews/types").PullTarget;

const { info, reviews } = resultOf(resultSample());
const target = (cid: string, over: Partial<PullTarget> = {}): PullTarget => ({
  cid, name: info.name!, own: cid === info.cid, depth: 50, mode: "first", tag: "t", taskId: "x", status: "done", postedAt: new Date(NOW).toISOString(),
  cost: 0, note: null, info, reviews, collectedAt: new Date(NOW).toISOString(), ...over,
});
const own = mergeTargets(info.cid!, [target(info.cid!)], true);
const rival = mergeTargets("rival", [target("rival", { info: { ...info, cid: "rival", name: "Rival Dental", rating: 4.9, reviewsCount: 400 } })], false);
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const noop = () => undefined;

describe("a review card", () => {
  const riley = reviews.find((r) => r.rating === 1)!;
  const html = draw(createElement(ReviewCard, { review: riley }));

  it("shows the reviewer's words and name as text, never as markup", () => {
    assert.ok(!/<img[\s>]/i.test(html), "no image tag at all");
    assert.ok(!html.includes("<b>Riley</b>"));
    assert.ok(html.includes("&lt;b&gt;Riley&lt;/b&gt;"));
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt; Billing was a mess."));
  });

  it("uses the name's first letter as the avatar, and the stars in words for screen readers", () => {
    // "<b>Riley</b>" → its first letter or digit is "b".
    assert.match(html, />B<\/span>/);
    assert.match(html, /1 out of 5 stars/);
  });

  it("shows the owner's reply and how long it took", () => {
    const jordan = draw(createElement(ReviewCard, { review: reviews[0] }));
    assert.match(jordan, /Owner’s reply/);
    assert.match(jordan, /18 h later/);
    assert.match(jordan, /Local Guide/);
    assert.match(jordan, /1 photo, not shown/);
  });

  it("links only to Google, and loads no picture from it", () => {
    const jordan = draw(createElement(ReviewCard, { review: reviews[0] }));
    // Every address in it: the review on Google, and the app's own Google logo file.
    const urls = [...jordan.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(urls.filter((u) => !u.startsWith("/brand-icons/")), ["https://www.google.com/maps/reviews/data=!4m8!14m7!1m6!2m5!1sFIXTURE1"]);
    assert.ok(!/src="(https?:)?\/\//i.test(jordan), "nothing is loaded from another site");
    const casey = draw(createElement(ReviewCard, { review: reviews.find((r) => r.author === "Casey Morrow")! }));
    assert.ok(![...casey.matchAll(/href="([^"]+)"/g)].some((m) => !m[1].startsWith("/brand-icons/")), "a javascript: link is never drawn");
  });

  it("marks search matches without changing the words", () => {
    const marked = draw(createElement(ReviewCard, { review: reviews[0], query: "front desk" }));
    assert.match(marked, /<mark[^>]*>front desk<\/mark>/);
  });
});

describe("a card's reply tools", () => {
  const casey = reviews.find((r) => r.author === "Casey Morrow")!;
  const kit = (draft: import("@/lib/local/reviews/types").ReplyDraft | null) => ({
    urlOf: (r: typeof casey) => replyUrlOf(r.url, own.cid, own.placeId),
    draftOf: () => draft,
    busy: new Set<string>(),
    problems: {},
    writer: { model: "sample/trail-writer", line: "Written by sample/trail-writer: one short request on your OpenRouter key, billed at that model's rate." },
    write: noop, save: noop, replied: noop, discard: noop,
  });

  it("offers Reply on Google (the business on Google Maps when the review has no link) and an AI draft", () => {
    const html = draw(createElement(ReviewCard, { review: casey, kit: kit(null) }));
    assert.match(html, /Reply on Google/);
    assert.match(html, /href="https:\/\/www\.google\.com\/maps\?cid=1234567890123456789"/);
    assert.match(html, /Draft a reply with AI/);
    assert.match(html, /Mark as replied/);
    assert.doesNotMatch(html, /Reply drafted/);
  });

  it("shows a draft as plain text in an editable box, marked drafted, with its buttons", () => {
    const text = "Casey, we're sorry. <img src=x onerror=alert(1)> Please get in touch.";
    const html = draw(createElement(ReviewCard, { review: casey, kit: kit({ text, model: "sample/trail-writer", at: "2026-12-06T10:00:00Z", edited: false, repliedAt: null }) }));
    assert.match(html, /Reply drafted/);
    assert.match(html, /<textarea[^>]*>Casey, we&#x27;re sorry\. &lt;img src=x onerror=alert\(1\)&gt; Please get in touch\.<\/textarea>/);
    // The one picture is the app's own Google logo file; the AI's "<img …>" is text in the box.
    assert.deepEqual([...html.matchAll(/<img[^>]*src="([^"]*)"/gi)].map((m) => m[1]).filter((src) => !src.startsWith("/brand-icons/")), [], "the AI's words are never markup");
    assert.ok(!/onerror=alert\(1\)>/.test(html));
    for (const button of ["Copy and open on Google", "Copy", "Regenerate", "Mark as replied", "Discard"]) assert.ok(html.includes(button), button);
    assert.match(html, /Written by sample\/trail-writer\./);
  });

  it("says Marked as replied until Google's own answer arrives, and then shows only Google's", () => {
    const marked = { text: "", model: "", at: "2026-12-06T10:00:00Z", edited: false, repliedAt: "2026-12-06T11:00:00Z" };
    assert.match(draw(createElement(ReviewCard, { review: casey, kit: kit(marked) })), /Marked as replied/);
    const answered = { ...casey, reply: "Thanks, Casey. We've called you.", replyAt: "2026-12-07T09:00:00Z" };
    const html = draw(createElement(ReviewCard, { review: answered, kit: kit(marked) }));
    assert.doesNotMatch(html, /Marked as replied|Draft a reply with AI|<textarea/);
    assert.match(html, /Open on Google/);
    assert.match(html, /Owner’s reply/);
  });
});

describe("the number tabs", () => {
  const rows = monthRows(own, NOW);
  // The timeline at now, as the page starts it (its bar is in the page's tab bar, not in the tabs).
  const tl = { count: rows.table.length, index: rows.table.length - 1, playing: false, reduced: true, previous: null, setIndex: noop, play: noop, pause: noop, toggle: noop, step: noop, onKeyDown: noop };
  type Tl = typeof tl;
  /** One tab, drawn the way the page draws it: the numbers worked out by useNumbers. */
  type Kit = import("../ReplyBox").ReplyKit;
  const tab = (name: "summary" | "months" | "topics" | "targets" | "competitors" | "reply", at: Tl = tl, set = own, kit: Kit | null = null, sets = [own, rival]) => {
    const Panel = () => {
      const d = Tabs.useNumbers({ set, sets, now: NOW, rows, tl: at, extraWords: ["dentist"] });
      if (name === "months") return createElement(Tabs.MonthsTab, { d });
      if (name === "topics") return createElement(Tabs.TopicsTab, { d, onTopic: noop });
      if (name === "targets") return createElement(Tabs.TargetsTab, { d, onPull: noop, onYours: noop });
      if (name === "competitors") return createElement(Tabs.CompetitorsTab, { d, onPull: noop });
      if (name === "reply") return createElement(Tabs.ReplyTab, { d, kit: null, onShowOnWall: noop });
      return createElement(Tabs.SummaryTab, { d, kit, onTab: noop, onTopic: noop, onPull: noop, onYours: noop });
    };
    return draw(createElement(Panel));
  };
  const back = { ...tl, index: rows.table.length - 3 };

  it("Summary: the tiles in one compact row, then stars, reviews a month and rating by month", () => {
    const html = tab("summary");
    for (const label of ["Rating", "New reviews a month", "Answered", "With words", "From Local Guides", "Newest review"]) assert.ok(html.includes(label), label);
    assert.match(html, /4\.6/);
    assert.match(html, />40%</); // 2 of 5 answered
    assert.match(html, /title="2 of 5 · median reply 21 h"/, "a tile's detail is on hover too");
    for (const card of ["rv-stars", "rv-pace", "rv-rating"]) assert.match(html, new RegExp(`aria-labelledby="${card}" class="[^"]*flex h-full flex-col`), `${card} fills its row`);
  });

  it("Summary: a second row previewing Topics, Needs a reply and Targets, each opening its tab", () => {
    const html = tab("summary");
    for (const card of ["rv-sum-topics", "rv-sum-reply", "rv-sum-needed"]) assert.match(html, new RegExp(`aria-labelledby="${card}" class="[^"]*flex h-full flex-col`), `${card} fills its row`);
    for (const name of ["Topics", "Needs a reply", "Targets"]) assert.ok(html.includes(`aria-label="Open the ${name} tab"`), name);
    assert.match(html, /Happy reviewers \(4–5★\)/);
    assert.match(html, /Needs a reply \(2\)/);
    // The newest unanswered 1–2★ first, its words as text.
    const lines = [...html.matchAll(/<ul aria-label="The newest 2 unhappy reviews without a reply"[\s\S]*?<\/ul>/g)];
    assert.equal(lines.length, 1);
    assert.equal([...lines[0][0].matchAll(/<li/g)].length, 2);
    assert.ok(lines[0][0].includes("&lt;img src=x onerror=alert(1)&gt; Billing was a mess."), "the review is text");
    assert.doesNotMatch(lines[0][0], /Draft a reply/, "no reply tools without the kit (a competitor's reviews)");
    // Reviews needed, compact, and the competitor still ahead: Rival Dental, 400 on Google to the business's 214.
    for (const target of ["4.5★", "4.7★", "4.8★", "4.9★"]) assert.ok(html.includes(target), target);
    assert.match(html, /Next to pass: <b[^>]*>Rival Dental<\/b>/);
    assert.match(html, /400 reviews to your 214/);
    assert.match(tab("summary", tl, own, null, [own]), /No competitors pulled yet\./);
    assert.match(tab("summary", tl, rival), /worked out for your own business/);
  });

  it("Summary's preview drafts a reply on the business's own reviews, and points to a draft that's there", () => {
    const kit = (drafted: boolean): Kit => ({
      urlOf: () => null,
      draftOf: (r) => (drafted && r.author === "Casey Morrow" ? { text: "Thanks, Casey.", model: "m", at: "2026-12-06T10:00:00Z", edited: false, repliedAt: null } : null),
      busy: new Set<string>(),
      problems: {},
      writer: { model: "m", line: "Written by m." },
      write: noop, save: noop, replied: noop, discard: noop,
    });
    assert.equal([...tab("summary", tl, own, kit(false)).matchAll(/Draft a reply</g)].length, 2);
    const html = tab("summary", tl, own, kit(true));
    assert.equal([...html.matchAll(/Draft a reply</g)].length, 1);
    assert.match(html, /See the draft/);
    assert.match(tab("summary", back), /Topics \(now\)/, "back in time, the previews say they're today's");
  });

  it("shows what was true back in time when the timeline is there", () => {
    const html = tab("summary", back);
    // Two steps back from Dec 2026 is Oct 2026: the reviews posted by its end are the Oct 1 one only.
    assert.match(html, /Rating so far/);
    assert.match(html, /Answered so far/);
    assert.match(html, /Average of 1 review by Oct 2026/);
    assert.match(html, /1 rated review by Oct 2026/);
    assert.doesNotMatch(tab("summary"), /so far</, "at now the tiles are today's");
    assert.match(tab("months", back), /aria-current="date"/);
  });

  it("By month: the table beside both charts, scrolling in its own box", () => {
    const html = tab("months");
    assert.match(html, /By month/);
    assert.equal((html.match(/role="img"/g) ?? []).length, 2);
    assert.match(html, /class="absolute inset-0 overflow-auto"><table/);
  });

  it("Targets: reviews needed from Google's figures when not every review was pulled, and passing the competitor", () => {
    const html = tab("targets");
    // 5 pulled of 214 on Google: not all, so it starts from Google's rounded 4.6 × 214.
    assert.match(html, /from Google’s 214 reviews/);
    // 4.7: (4.7 × 214 − 4.6 × 214) / 0.3 = 71.3 → 72
    assert.match(html, />72</);
    assert.match(html, /Passing competitors’ review counts/);
    assert.match(html, /Rival Dental/);
    assert.match(tab("targets", tl, rival), /Targets are for your own business/);
  });

  it("Competitors: the race by review count, the user's own named as theirs, and the comparison", () => {
    const html = tab("competitors");
    assert.match(html, /<ol aria-label="Reviews on Google, now, most first"/);
    assert.match(html, /You \(Sample Dental Studio\)/);
    // Rival Dental has 400 on Google, the business 214: the rival first.
    assert.ok(html.indexOf("Rival Dental") < html.indexOf("You (Sample Dental Studio)"));
    assert.match(html, /\(you\)/);
  });

  it("Needs a reply: the unanswered unhappy reviews, newest first", () => {
    const html = tab("reply");
    assert.match(html, /2 reviews of 1–2★ without a reply/);
    assert.equal([...html.matchAll(/<article/g)].length, 2);
    assert.match(html, /Show them on the wall/);
  });

  it("Topics: happy and unhappy side by side", () => {
    const html = tab("topics");
    assert.match(html, /Happy reviewers \(4–5★\) mention/);
    assert.match(html, /Unhappy reviewers \(1–2★\) mention/);
  });
});


describe("the wall", () => {
  const page = (list: typeof own.reviews, p: number, size: 24 | 48 | 96) => draw(createElement(Wall, { set: { ...own, reviews: list }, list, filter: NO_FILTER, onFilter: noop, page: p, size, onPage: noop }));
  const many = Array.from({ length: 130 }, (_, i) => ({ ...reviews[0], id: `r${String(i).padStart(3, "0")}`, at: new Date(NOW - i * 86_400_000).toISOString() }));

  it("draws every card in the sorted order, and says which reviews show", () => {
    const list = applyFilter(own.reviews, { ...NO_FILTER, sort: "lowest" }, NOW);
    const html = draw(createElement(Wall, { set: own, list, filter: { ...NO_FILTER, sort: "lowest" }, onFilter: noop, page: 1, size: 48, onPage: noop }));
    const order = [...html.matchAll(/data-review="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(order, list.map((r) => r.id));
    assert.match(html, /Reviews 1–5 of 5/);
    assert.doesNotMatch(html, /Previous/, "one page needs no pager");
  });

  it("shows one page at a time with numbered pages, Previous and Next, and the page size", () => {
    const html = page(many, 2, 24);
    const ids = [...html.matchAll(/data-review="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids, many.slice(24, 48).map((r) => r.id));
    assert.match(html, /Reviews 25–48 of 130/);
    assert.match(html, /<nav aria-label="Review pages"/);
    // 130 at 24 a page is 6 pages: 1 2 3 4 … 6 around page 2.
    const numbers = [...html.matchAll(/<button[^>]*>(\d+)<\/button>/g)].map((m) => m[1]);
    assert.deepEqual(numbers, ["1", "2", "3", "4", "6"]);
    assert.match(html, /aria-current="page"[^>]*>2</);
    assert.match(html, />…</);
    for (const word of ["Previous", "Next", "Per page"]) assert.ok(html.includes(word), word);
    assert.match(html, /<option value="24" selected=""/);
  });

  it("shows the last page that exists when asked for one past it", () => {
    const html = page(many, 99, 48);
    assert.match(html, /Reviews 97–130 of 130/);
    assert.equal([...html.matchAll(/data-review=/g)].length, 34);
  });
});
