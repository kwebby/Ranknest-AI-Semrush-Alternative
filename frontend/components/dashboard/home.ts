/**
 * The AI home's decisions that are not about pixels: how a prompt is handed to AI chat, what Enter
 * does, what each capability card puts in the box and what a property switch does to it, how an
 * insight's change is worded, and which of the ticker's states a response lands in. Pure (no React, no DOM), so it is tested on its own
 * (components/dashboard/__tests__) and shared by AiHome, PromptBox, CapabilityCards and the ticker.
 */

import type { InsightCard, InsightChange, InsightKind, InsightsResponse, InsightsStage } from "@/lib/gsc/insights/types";
import { propertyDisplayName } from "@/lib/gsc/core";

/* ───────────────────────────── the hand-off to AI chat ───────────────────────────── */

/**
 * The longest prompt, once URL-encoded, the hand-off carries. The prompt rides in the query string
 * of a client navigation, and Next fetches the chat page's payload with that URL: past Node's 16 KB
 * header limit the request is refused (431) and the user lands on an error page instead of a
 * chat. Non-Latin text grows up to nine times when encoded, so the limit is on the encoded form.
 */
export const HANDOFF_LIMIT = 6000;

/**
 * The most AI chat takes in one message: its Composer stops at 4,000 characters and the chat page
 * cuts a hand-off to the same, so a longer prompt would arrive with its tail missing and no word
 * about it. Counted the way String.length and the chat's slice count (UTF-16 code units).
 */
export const HANDOFF_MAX_CHARS = 4000;

/**
 * The text with any lone half of a surrogate pair replaced by U+FFFD, as String#toWellFormed does.
 * Typing and pasting never make one, but a slice can cut an emoji in two (an insight's prompt
 * quotes a clipped query), and encodeURIComponent throws URIError on it: during render, that took
 * the whole dashboard down.
 */
export function wellFormed(text: string): string {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
}

/** /ai/chat?q=…&from=dashboard — the chat page starts the run and drops q from the URL. */
export function handoffHref(prompt: string): string | null {
  const text = wellFormed(prompt.trim());
  if (!text || text.length > HANDOFF_MAX_CHARS) return null;
  const q = encodeURIComponent(text);
  return q.length > HANDOFF_LIMIT ? null : `/ai/chat?q=${q}&from=dashboard`;
}

/**
 * Why a prompt can't be handed over, so the box can say which fix helps: "chars" is more than AI
 * chat takes in a message (shorten it); "encoded" fits the chat but not the URL, which happens to
 * long non-Latin text (pasting it into AI chat itself works). Null when it can go, or is blank.
 */
export function handoffProblem(prompt: string): "chars" | "encoded" | null {
  const text = prompt.trim();
  if (!text) return null;
  if (text.length > HANDOFF_MAX_CHARS) return "chars";
  return handoffHref(text) === null ? "encoded" : null;
}

/** True when there is text but too much of it to hand over (the box says so instead of failing). */
export const tooLongToHandOff = (prompt: string): boolean => handoffProblem(prompt) !== null;

/* ───────────────────────────── filling the box ───────────────────────────── */

/**
 * What the box holds after a capability card or an insight's "Ask AI". It replaces only an empty
 * box, or one that still holds exactly what the last card put there. Words the user wrote stay,
 * with the card's words on a line of their own after them: setting the value from script also
 * empties the browser's undo history, so replaced text could not be got back.
 */
export function fillPrompt(current: string, lastFill: string | null, text: string): { value: string; replaced: boolean } {
  if (!current.trim() || current === lastFill) return { value: text, replaced: true };
  return { value: `${current.replace(/\s+$/, "")}\n${text}`, replaced: false };
}

/** The header's property as the box keeps track of it: its siteUrl ("" for none) and its name. */
export interface BoxProperty {
  siteUrl: string;
  site: string | null;
}

/** What a card last put in the box, untouched since. */
export interface BoxFill {
  text: string;
  /** The property in the header when the card was picked. */
  siteUrl: string;
  /**
   * Writes the same prompt for another property (a capability card). Absent for an insight's
   * prompt, which quotes one property's numbers and means nothing for another.
   */
  rebuild?: (site: string | null) => string;
}

/**
 * The box after the header switches property. A card's prompt that is still untouched is written
 * again for the new property, or emptied when it can't be (an insight's). Otherwise a run would
 * start with one site's name under another property, so its audit, report and memories would be
 * filed in the wrong Brain and Library. What the user wrote or changed is theirs and stays;
 * staleSite then says it names the previous property.
 */
export function boxAfterSwitch(prompt: string, fill: BoxFill | null, to: BoxProperty): { prompt: string; fill: BoxFill | null } {
  if (!fill || prompt !== fill.text) return { prompt, fill: null };
  if (fill.siteUrl === to.siteUrl) return { prompt, fill };
  if (!fill.rebuild) return { prompt: "", fill: null };
  const text = fill.rebuild(to.site);
  return { prompt: text, fill: { ...fill, text, siteUrl: to.siteUrl } };
}

/**
 * The previous property's name when the box was written for it and still names it, now that the
 * header shows another one; null when the words and the header agree. AI chat works on the
 * header's property, so the box warns rather than letting the user send it unaware.
 */
export function staleSite(prompt: string, writtenFor: BoxProperty | null, now: BoxProperty): string | null {
  if (!writtenFor?.site || writtenFor.siteUrl === now.siteUrl) return null;
  return prompt.toLowerCase().includes(writtenFor.site.toLowerCase()) ? writtenFor.site : null;
}

/**
 * What a keydown in the prompt box means. Enter sends; Shift+Enter is the browser's own newline.
 * While an input method is composing (Japanese, Chinese, Korean), Enter confirms the characters
 * and must never send half a word.
 */
export function enterIntent(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): "send" | "newline" | null {
  if (e.key !== "Enter") return null;
  // keyCode 229 is how Chromium reports a key the IME is holding, even after isComposing clears.
  if (e.isComposing || e.keyCode === 229) return null;
  return e.shiftKey ? "newline" : "send";
}

/* ───────────────────────────── the property and the user ───────────────────────────── */

/** "kelmio.example" — what the header picker shows, for sentences and prompts. */
export const propertyName = (p: { siteUrl: string; displayName?: string } | null | undefined): string | null =>
  p ? p.displayName?.trim() || propertyDisplayName(p.siteUrl) : null;

/** "Alex" from "Alex Morgan". Null when there is no usable name, so the greeting just drops it. */
export function firstName(name: string | null | undefined): string | null {
  const first = String(name ?? "").trim().split(/\s+/)[0] ?? "";
  // A sign-in that only knows an address gives "alex@kelmio.example"; that is not a name to greet.
  return first && !first.includes("@") ? first : null;
}

/**
 * Whether AI chat will look through the property's Brain: the chat's Memory switch (on unless the
 * user turned it off, stored as "0") and a working local database, which is all the Brain needs.
 * Null while the database answer is still on its way, so the line doesn't flip from on to off.
 */
export function brainState(pref: string | null, dbReady: boolean | null): "on" | "off" | null {
  if (pref === "0") return "off";
  if (dbReady === null) return null;
  return dbReady ? "on" : "off";
}

/* ───────────────────────────── capability cards ───────────────────────────── */

export type CapabilityId = "audit-pdf" | "losing-keywords" | "content-brief" | "carousel" | "not-indexed" | "llms-txt";

export interface Capability {
  id: CapabilityId;
  /** Verb first, in the user's words. */
  title: string;
  /** One line on what comes back. */
  detail: string;
  /**
   * What the card puts in the prompt box. A prompt that needs the user's topic ends in ": " so
   * the caret waits right there. Never sent by the click: most of these spend credits, and AI chat
   * asks before it does, but only a message the user sent may start one.
   */
  prompt: (site: string | null) => string;
}

export const CAPABILITIES: Capability[] = [
  {
    id: "audit-pdf",
    title: "Audit my site and make a client PDF",
    detail: "Crawl, score, then a branded PDF",
    prompt: (site) =>
      site ? `Audit ${site} and make a client PDF report from the results.` : "Audit my site and make a client PDF report from the results. The site is: ",
  },
  {
    id: "losing-keywords",
    title: "Find keywords I'm losing",
    detail: "Last 28 days against the 28 before",
    prompt: (site) =>
      `Which keywords is ${site ?? "my site"} losing clicks on? Compare the last 28 days with the 28 before, say why each one dropped and what to fix first.`,
  },
  {
    id: "content-brief",
    title: "Write a content brief",
    detail: "Headings, questions and gaps, as a doc",
    prompt: (site) => (site ? `Write a content brief for ${site} about: ` : "Write a content brief about: "),
  },
  {
    id: "carousel",
    title: "Build a carousel",
    detail: "Instagram slides in your brand voice",
    prompt: () => "Build an Instagram carousel about: ",
  },
  {
    id: "not-indexed",
    title: "Check pages Google hasn't indexed",
    detail: "What's missing from Google, and why",
    prompt: (site) => `Which pages on ${site ?? "my site"} has Google not indexed, and why? Tell me what to fix first.`,
  },
  {
    id: "llms-txt",
    title: "Make llms.txt",
    detail: "A map of your site for AI assistants",
    prompt: (site) => (site ? `Make an llms.txt for ${site}.` : "Make an llms.txt for my site: "),
  },
];

/* ───────────────────────────── insight cards ───────────────────────────── */

/** The order the ticker shows the kinds in, whatever order they arrive in. */
export const KIND_ORDER: InsightKind[] = ["declining", "increasing", "new_keyword", "new_page", "not_indexed", "research"];

export const KIND_LABEL: Record<InsightKind, string> = {
  declining: "Declining",
  increasing: "Increasing",
  new_keyword: "New keyword",
  new_page: "New page",
  not_indexed: "Not indexed",
  research: "Research more",
};

/** Good or bad news, which only picks the colour: the label, arrow and sign carry the meaning. */
export type KindTone = "good" | "bad" | "warn" | "neutral";

export const KIND_TONE: Record<InsightKind, KindTone> = {
  declining: "bad",
  increasing: "good",
  new_keyword: "good",
  new_page: "good",
  not_indexed: "warn",
  research: "neutral",
};

/** Cards in KIND_ORDER; two of a kind keep the order the server sent. */
export function sortCards(cards: InsightCard[]): InsightCard[] {
  const rank = (k: InsightKind) => {
    const i = KIND_ORDER.indexOf(k);
    return i < 0 ? KIND_ORDER.length : i;
  };
  return cards
    .map((card, i) => ({ card, i }))
    .sort((a, b) => rank(a.card.kind) - rank(b.card.kind) || a.i - b.i)
    .map(({ card }) => card);
}

export interface ChangeView {
  /** Which way the number moved, as the user reads it: for position, "up" is up the results. */
  direction: "up" | "down" | "flat" | "new";
  /** Whether that is good news here; null when there is nothing to compare with. */
  good: boolean | null;
  /** "+43", "−73", "+1.2" — null for something new. */
  delta: string | null;
  /** The same in words for screen readers: "down 73 clicks", "dropped 4.3 places". */
  label: string;
}

const MINUS = "−";
const UNIT: Record<InsightChange["metric"], string> = { clicks: "clicks", impressions: "impressions", position: "places", pages: "pages" };

function amount(n: number, metric: InsightChange["metric"]): string {
  return metric === "position" ? n.toFixed(1) : Math.round(n).toLocaleString("en-US");
}

/**
 * The arrow and sign that go next to a card's change text. Position is the odd one: a smaller
 * number is better, so 3.1 → 7.4 is "dropped 4.3 places" with a down arrow, not "+4.3". On the
 * not-indexed card more pages is worse news, whichever way the arrow points.
 */
export function changeView(kind: InsightKind, change: InsightChange | undefined): ChangeView | null {
  if (!change || !Number.isFinite(change.to)) return null;
  if (change.from === null || !Number.isFinite(change.from)) {
    // "New 2 new pages not indexed" says it twice: the not-indexed count is new by definition.
    return kind === "not_indexed" ? null : { direction: "new", good: null, delta: null, label: "new" };
  }
  const { metric } = change;
  // How far it moved the way the user counts "better" for the metric.
  const diff = metric === "position" ? change.from - change.to : change.to - change.from;
  const size = Math.abs(diff);
  const shown = amount(size, metric);
  if (shown === amount(0, metric)) return { direction: "flat", good: null, delta: "0", label: "no change" };
  const up = diff > 0;
  const good = kind === "not_indexed" ? !up : up;
  const label =
    metric === "position" ? `${up ? "moved up" : "dropped"} ${shown} places` : `${up ? "up" : "down"} ${shown} ${UNIT[metric]}`;
  return { direction: up ? "up" : "down", good, delta: `${up ? "+" : MINUS}${shown}`, label };
}

/**
 * A card's change text split where the engine already joins its facts (" · "): the first fact is
 * the change itself and sits next to the arrow; the rest ("pos 3.1 → 7.4", "first seen 20 Sep")
 * go on the line under it. A narrow box then never breaks one fact across two lines
 * ("pos | 3.1 → 7.4") or cuts the last one off mid-word.
 */
export function changeParts(text: string | null | undefined): { head: string; rest: string } | null {
  const parts = String(text ?? "")
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? { head: parts[0], rest: parts.slice(1).join(" · ") } : null;
}

/**
 * Whether the not-indexed card needs its own "Google says: …" line. The engine's plain sentence
 * for that card already quotes Google's coverage state; an AI-written line may not.
 */
export const showCoverage = (card: Pick<InsightCard, "coverageState" | "line">): boolean =>
  !!card.coverageState && !(card.line ?? "").includes(card.coverageState);

const SERIES_WORD: Record<NonNullable<InsightCard["seriesMetric"]>, string> = {
  clicks: "Clicks",
  impressions: "Impressions",
  position: "Average position",
  count: "Pages not indexed",
};

/** What the sparkline says when it can't be seen: the metric, the span and where it ended. */
export function sparkLabel(card: InsightCard): string {
  const end = card.change?.text ? `: ${card.change.text}` : "";
  const days = card.series?.length ?? 0;
  // One point is not a line: the box shows "New" instead, and this says why.
  if (days < 2) return `No history yet${end}`;
  const metric = card.seriesMetric ?? (card.change?.metric === "pages" ? "count" : card.change?.metric) ?? "clicks";
  const lower = metric === "position" ? " (lower is better)" : "";
  return `${SERIES_WORD[metric]} per day over ${days} days${lower}${end}`;
}

/** Why a keyword moved, worked out from the numbers, in a few words for the card. */
export function causeLabel(kind: InsightKind, cause: InsightCard["cause"]): string | null {
  if (!cause) return null;
  const down = kind === "declining";
  switch (cause) {
    case "ranking":
      return down ? "Ranking dropped" : "Ranking rose";
    case "demand":
      return down ? "Fewer searches" : "More searches";
    case "ctr":
      return down ? "Fewer clicks per view" : "More clicks per view";
    default:
      return "Several causes";
  }
}

/** "2 Oct 2026" from "2026-10-02", read as a calendar day (no timezone can move it a day). */
export function dayLabel(ymd: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? ""));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime()) || d.getUTCDate() !== Number(m[3])) return null;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/* ───────────────────────────── the Overview's extra views and details ───────────────────────────── */

export type InsightLayout = "home" | "board" | "lines";
export const INSIGHT_LAYOUTS: readonly InsightLayout[] = ["home", "board", "lines"];

/** Names a card across refreshes, so the selected one stays selected while its notes are filled in. */
export const cardKey = (card: Pick<InsightCard, "kind" | "subject">): string => `${card.kind}:${card.subject}`;

/** The selected card, or the first one when nothing is selected or it is no longer there. */
export const selectedCard = (cards: InsightCard[], key: string | null): InsightCard | null =>
  cards.find((c) => cardKey(c) === key) ?? cards[0] ?? null;

/** The board's columns: the same cards, grouped by what to do about them. */
export const BOARD: { label: string; why: string; kinds: InsightKind[] }[] = [
  { label: "Fix", why: "Losing clicks, or missing from Google", kinds: ["declining", "not_indexed"] },
  { label: "Build on", why: "Gaining, or just starting to show", kinds: ["increasing", "new_keyword", "new_page"] },
  { label: "Look into", why: "Needs an answer before you act", kinds: ["research"] },
];

/** A series holds both periods only when it covers exactly these days, 28 in each. */
export const PERIOD_DAYS = 28;
export const hasBothPeriods = (series: readonly number[] | undefined): boolean => series?.length === PERIOD_DAYS * 2;

const shiftDay = (ymd: string, days: number): Date | null => {
  if (!dayLabel(ymd)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days));
};
const shortDay = (d: Date): string => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** "28 Nov" for a point of a series that ends on `through`, or null when the day isn't known. */
export function pointDay(through: string | null | undefined, index: number, length: number): string | null {
  const d = through ? shiftDay(through, index - (length - 1)) : null;
  return d ? shortDay(d) : null;
}

/** "4 to 31 Oct" and "1 to 28 Nov": the two periods the cards compare, ending on `through`. */
export function periodLabels(through: string | null | undefined): { previous: string; current: string } | null {
  if (!through) return null;
  const span = (from: number, to: number): string | null => {
    const a = shiftDay(through, from);
    const b = shiftDay(through, to);
    if (!a || !b) return null;
    return a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()} to ${shortDay(b)}` : `${shortDay(a)} to ${shortDay(b)}`;
  };
  const previous = span(1 - PERIOD_DAYS * 2, -PERIOD_DAYS);
  const current = span(1 - PERIOD_DAYS, 0);
  return previous && current ? { previous, current } : null;
}

/** A full address as its path ("/gear/tents"); anything else as it is. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

const METRIC_LABEL: Record<InsightChange["metric"], string> = { clicks: "Clicks", impressions: "Impressions", position: "Position", pages: "Pages" };

/**
 * A card's facts as label and value, for the details panel. The first is the change, from its own
 * numbers; the rest are the engine's other facts ("pos 6.3 → 6.8", "first seen 9 Nov"), relabelled.
 */
export function detailRows(card: InsightCard): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  const { change } = card;
  if (change && Number.isFinite(change.to)) {
    const view = changeView(card.kind, change);
    const to = amount(change.to, change.metric);
    const compared = change.from !== null && Number.isFinite(change.from);
    rows.push({
      label: card.kind === "not_indexed" ? "Pages not indexed" : METRIC_LABEL[change.metric],
      value: compared ? `${amount(change.from as number, change.metric)} → ${to}${view?.delta && view.delta !== "0" ? ` (${view.delta})` : ""}` : to,
    });
  }
  for (const fact of (changeParts(change?.text)?.rest ?? "").split(" · ").filter(Boolean)) {
    const known = /^(pos|first seen) (.+)$/i.exec(fact);
    if (!known) rows.push({ label: "Detail", value: fact });
    else rows.push({ label: known[1].toLowerCase() === "pos" ? "Position" : "First seen", value: known[2] });
  }
  if (card.firstSeen && !rows.some((r) => r.label === "First seen")) {
    const day = dayLabel(card.firstSeen);
    if (day) rows.push({ label: "First seen", value: day });
  }
  const cause = causeLabel(card.kind, card.cause);
  if (cause) rows.push({ label: "Why", value: cause });
  return rows;
}

/* ───────────────────────────── the ticker's states ───────────────────────────── */

export type TickerView =
  /** Waiting on the property list or the first answer: final-size skeletons, after 300 ms. */
  | { view: "loading" }
  /** Search Console isn't connected: the connect action. */
  | { view: "connect"; message: string | null }
  /** Connected, but no property to show. */
  | { view: "choose" }
  /** Nothing stored yet and the first computation is running. */
  | { view: "computing" }
  /** Demo data: the ticker is hidden, with a note saying why. */
  | { view: "demo" }
  /**
   * Couldn't load, or the last computation failed; earlier cards still show when there are any.
   * `cause` decides the way on: "offline" (the request failed) and "slow" (polling gave up) can
   * be retried at once; "engine" (the server's recompute failed) can't, as the server waits ten
   * minutes after a failure before it asks Google again, so the ticker checks back by itself.
   */
  | { view: "failed"; message: string; cards: InsightCard[]; cause: "offline" | "slow" | "engine" }
  /**
   * Computed, and nothing moved enough to call out. The engine still sends its "research more"
   * card then (it always does), which becomes the notice's one suggestion.
   */
  | { view: "quiet"; research: InsightCard | null }
  | { view: "cards"; cards: InsightCard[]; updating: boolean };

/** Where a running recompute is, in the user's words (the engine reports it while it works). */
export const STAGE_LABEL: Record<InsightsStage, string> = {
  dataset: "Reading Search Console",
  cards: "Finding what moved",
  series: "Drawing the trend lines",
  indexation: "Checking what Google indexed",
  narration: "Writing the notes",
};

export const stageLabel = (stage: InsightsStage | null | undefined): string | null => (stage ? (STAGE_LABEL[stage] ?? null) : null);

export const DEFAULT_FAILURE = "Couldn't work out today's insights.";
export const SLOW_MESSAGE = "This is taking longer than usual.";

/** Whether the client should keep asking /api/insights/status. */
export const shouldPoll = (status: InsightsResponse["status"] | undefined): boolean => status === "computing" || status === "stale";

/**
 * How long to wait before the next status check, from how long it has been running while the
 * window was in view (useInsights doesn't count the time it spent hidden): every 2 s for the
 * first half minute, then every 5 s, and null after five minutes, when the ticker stops and
 * offers a retry instead of polling forever.
 */
export function pollDelay(elapsedMs: number): number | null {
  if (elapsedMs >= 5 * 60_000) return null;
  return elapsedMs < 30_000 ? 2000 : 5000;
}

/**
 * A stopwatch that runs only while the window is in view, for pollDelay's budget: time spent in
 * another app doesn't count, so a user who comes back after ten minutes gets a fresh check, not
 * "taking longer than usual" about work that finished while they were away. `now` is injectable
 * for tests.
 */
export function inViewClock(hidden: boolean, now: () => number = Date.now) {
  const started = now();
  let hiddenFor = 0;
  let hiddenSince: number | null = hidden ? started : null;
  return {
    elapsed: (): number => now() - started - hiddenFor - (hiddenSince === null ? 0 : now() - hiddenSince),
    hide(): void {
      hiddenSince ??= now();
    },
    show(): void {
      if (hiddenSince === null) return;
      hiddenFor += now() - hiddenSince;
      hiddenSince = null;
    },
  };
}

/**
 * What a status check during a recompute does to the cards on screen. The engine stores a first
 * computation's cards as soon as it has them, before the trend lines, the URL Inspection checks
 * and the AI notes, and the status answer carries them: they show at once, marked "Updating…",
 * and each later check fills them in (`provisional`). Cards that were stored before this
 * recompute began stay as they are until it ends: swapping finished cards for half-made ones and
 * back would only flicker.
 */
export function afterStatusCheck(
  shown: { data: InsightsResponse | null; provisional: boolean },
  polled: InsightsResponse,
): { data: InsightsResponse | null; provisional: boolean } {
  const showing = shown.data?.cards.length ?? 0;
  if (polled.cards.length && (!showing || shown.provisional)) return { data: polled, provisional: true };
  return shown;
}

/**
 * When the ticker checks again by itself after the engine reported a failed recompute. The engine
 * waits ten minutes after a failure before it asks Google again (RETRY_AFTER_FAILURE_MS in
 * lib/gsc/insights/service.ts), so asking sooner only returns the same error. The check after
 * that may start a recompute, Google calls and the AI notes included, so it happens three times
 * at most; after that the user checks with the button. Null when no more are due.
 */
export const ERROR_RECHECK_MS = 10 * 60_000 + 15_000;
export const ERROR_RECHECKS = 3;
export const errorRecheckDelay = (done: number): number | null => (done < ERROR_RECHECKS ? ERROR_RECHECK_MS : null);

export function tickerView(input: {
  propertiesLoading: boolean;
  connected: boolean;
  siteUrl: string | null;
  response: InsightsResponse | null;
  loading: boolean;
  /** The request itself failed (network, a non-JSON answer). */
  failed: string | null;
  /** Polling gave up after pollDelay's five minutes. */
  slow: boolean;
}): TickerView {
  const { response, failed, slow } = input;
  if (input.propertiesLoading) return { view: "loading" };
  if (!input.siteUrl) return input.connected ? { view: "choose" } : { view: "connect", message: null };
  if (!response) {
    if (failed && !input.loading) return { view: "failed", message: failed, cards: [], cause: "offline" };
    return { view: "loading" };
  }
  const cards = sortCards(response.cards ?? []);
  if (failed && !input.loading) return { view: "failed", message: failed, cards, cause: "offline" };
  switch (response.status) {
    case "no_property":
      return { view: "choose" };
    case "not_connected":
      return { view: "connect", message: response.message ?? null };
    case "demo":
      return { view: "demo" };
    case "error":
      return { view: "failed", message: response.message || DEFAULT_FAILURE, cards, cause: "engine" };
    case "computing":
      if (slow) return { view: "failed", message: SLOW_MESSAGE, cards, cause: "slow" };
      return cards.length ? { view: "cards", cards, updating: true } : { view: "computing" };
    case "stale":
      if (!cards.length) return slow ? { view: "failed", message: SLOW_MESSAGE, cards, cause: "slow" } : { view: "computing" };
      return { view: "cards", cards, updating: !slow };
    default:
      // The engine leaves a kind out when it has nothing to show, but always sends "research":
      // one lone research box under a two-thirds-empty row reads as broken, not as "all quiet".
      return cards.some((c) => c.kind !== "research")
        ? { view: "cards", cards, updating: false }
        : { view: "quiet", research: cards.find((c) => c.kind === "research") ?? null };
  }
}
