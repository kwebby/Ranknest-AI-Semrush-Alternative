"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChartLine, Columns3, LayoutGrid } from "lucide-react";
import { useProfile } from "@/components/providers/ProfileProvider";
import { useProperty } from "@/components/providers/PropertyProvider";
import { markHandoff } from "@/components/aichat/handoff";
import { PageContextChip } from "@/components/aichat/AttachmentTray";
import { readPageContext, usePageContext } from "@/components/aichat/pageContext";
import { Mascot } from "@/components/ui/Mascot";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { CapabilityCards } from "./CapabilityCards";
import { InsightDetails } from "./InsightDetails";
import { InsightsTicker, type ShownInsights } from "./InsightsTicker";
import { PromptBox, type PromptBoxHandle } from "./PromptBox";
import { useBrainState } from "./hooks";
import { useNarrow } from "./useNarrow";
import { useViewParam } from "./useViewParam";
import {
  INSIGHT_LAYOUTS,
  boxAfterSwitch,
  cardKey,
  fillPrompt,
  firstName,
  handoffHref,
  propertyName,
  selectedCard,
  staleSite,
  type BoxFill,
  type BoxProperty,
  type InsightLayout,
} from "./home";

const VIEWS: PageView<InsightLayout>[] = [
  { value: "home", label: "Home", icon: LayoutGrid },
  { value: "board", label: "Board", icon: Columns3 },
  { value: "lines", label: "Trend lines", icon: ChartLine },
];
const NOTHING_SHOWN: ShownInsights = { cards: [], site: null };

/**
 * The dashboard: the AI home. One centred column, read top to bottom:
 *
 *   1. the assistant (the brand mark, whose blocks move apart while the user writes), a
 *      greeting, and which property and Brain AI chat will work with;
 *   2. the prompt box, which hands the prompt to AI chat (/ai/chat?q=…&from=dashboard), where
 *      the run starts and is shown. Nothing streams here: the chat page owns runs and replies;
 *   3. "What AI chat can do": six jobs that fill the box;
 *   4. AI Insights: what changed on the property, each box with an "Ask AI" that fills the box.
 *
 * The details panel shows the selected insight. The toolbar switches the insights to a board or to
 * larger trend lines, which hide only the jobs, to make room. The box and what's in it stay.
 *
 * Filling never sends. A card's job may spend credits, and only a message the user sent may
 * start a run; the box is where they read it, change it and press Enter. Filling never throws
 * away what the user wrote either (fillPrompt).
 *
 * The property is plain text here. The sidebar's picker is the only one; switching it there
 * switches the line, the prompts the cards write and the insights. AI chat files the run under
 * the header's property, so a switch also rewrites a card's untouched prompt for the new property
 * (boxAfterSwitch), and the box warns when words written for the previous one still name it.
 *
 * The Search Console metrics that used to be this page live at /dashboard/performance.
 */
export function AiHome() {
  const router = useRouter();
  const { profile } = useProfile();
  const { selected, loading: propertiesLoading } = useProperty();
  const reduced = useReducedMotion();
  // Asked once the property list is in, so it is the selected property's Brain and not General's.
  const brain = useBrainState(propertiesLoading ? null : (selected?.siteUrl ?? ""));

  const [prompt, setPrompt] = useState("");
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  // "Include this page": the insight cards go with the hand-off only while this is on.
  const pageContext = usePageContext();
  const [pageOn, setPageOn] = useState(false);
  const box = useRef<PromptBoxHandle>(null);
  const boxWrap = useRef<HTMLDivElement>(null);

  const site = propertyName(selected);
  const name = firstName(profile.name);

  const [layout, setLayout] = useViewParam(INSIGHT_LAYOUTS, "home");
  const home = layout === "home";
  const narrow = useNarrow();
  const [shown, setShown] = useState<ShownInsights>(NOTHING_SHOWN);
  // Null until a card is picked: a wide window shows the first one, and a narrow one shows none.
  const [picked, setPicked] = useState<string | null>(null);
  const card = narrow && picked === null ? null : selectedCard(shown.cards, picked);

  // In a narrow window the panel opens over the lower part of the page: keep the picked card in view.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (narrow && picked !== null) scroller.current?.querySelector("[data-picked]")?.scrollIntoView({ block: "nearest" });
  }, [narrow, picked]);

  // After mount: the server's day can differ from the user's.
  const [today, setToday] = useState("");
  useEffect(() => {
    void Promise.resolve().then(() => setToday(new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", year: "numeric" })));
  }, []);

  // The header's property as the box tracks it: null until the property list is in.
  const siteKey = propertiesLoading ? null : (selected?.siteUrl ?? "");
  // What a card last put in the box, while it is untouched (boxAfterSwitch compares the text).
  const [lastFill, setLastFill] = useState<BoxFill | null>(null);
  // The property the box's words were written under: set when an empty box gets words, cleared
  // when it is emptied.
  const [writtenFor, setWrittenFor] = useState<BoxProperty | null>(null);

  // The header switched property: put the box right during this render (React's pattern for
  // state that follows a changed value), so the old site's prompt is never on screen, or sent,
  // under the new one.
  const [seenKey, setSeenKey] = useState(siteKey);
  if (seenKey !== siteKey) {
    setSeenKey(siteKey);
    if (siteKey !== null && lastFill) {
      const next = boxAfterSwitch(prompt, lastFill, { siteUrl: siteKey, site });
      setLastFill(next.fill);
      if (next.prompt !== prompt) {
        setPrompt(next.prompt);
        setWrittenFor(next.prompt.trim() ? { siteUrl: siteKey, site } : null);
      }
    }
  }
  const stale = siteKey === null ? null : staleSite(prompt, writtenFor, { siteUrl: siteKey, site });

  const change = useCallback(
    (value: string) => {
      setPrompt(value);
      if (!value.trim()) setWrittenFor(null);
      else if (!prompt.trim()) setWrittenFor(siteKey === null ? null : { siteUrl: siteKey, site });
    },
    [prompt, siteKey, site],
  );

  const send = useCallback(() => {
    const href = handoffHref(prompt);
    if (!href || sending) return;
    setSending(true);
    // The chat page sends ?q= only when this tab marked the same text moments ago
    // (components/aichat/handoff.ts) — a link from anywhere else merely fills the composer. Mark
    // exactly what the URL carries: handoffHref normalises the prompt.
    // The page context rides on the mark, never in the URL: a link cannot attach a page either.
    markHandoff(new URLSearchParams(href.slice(href.indexOf("?") + 1)).get("q") ?? prompt, undefined, undefined, pageOn ? readPageContext() : null);
    router.push(href);
  }, [prompt, sending, router, pageOn]);

  // A capability card or an insight's "Ask AI": put the words in the box (after the user's own,
  // if they wrote some), caret at the end, and bring the box into view if the user had
  // scrolled down to the insights. `rebuild` writes a capability's prompt for another property.
  const fill = useCallback(
    (text: string, rebuild?: (site: string | null) => string) => {
      const next = fillPrompt(prompt, lastFill?.text ?? null, text);
      setPrompt(next.value);
      // Only a box holding nothing but the card's words can be rewritten after a switch.
      setLastFill(next.replaced ? { text, siteUrl: siteKey ?? "", rebuild } : null);
      if (next.replaced) setWrittenFor(siteKey === null ? null : { siteUrl: siteKey, site });
      boxWrap.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
      box.current?.focusEnd();
    },
    [prompt, lastFill, siteKey, site, reduced],
  );

  return (
    <>
      <PageTools views={VIEWS} view={layout} onView={setLayout} />
      <Frame
        title="Overview"
        meta={today}
        flush
        inspector={narrow && !card ? null : <InsightDetails card={card} site={site} onAsk={fill} onClose={narrow ? () => setPicked(null) : undefined} />}
        inspectorLabel="Insight details"
      >
        {/* One box in all three views, so switching keeps what's typed and the cards already loaded.
            On the board it fills the window, and its columns scroll. */}
        <div ref={scroller} className="flex min-h-0 flex-1 scroll-pt-14 scroll-pb-(--tools-room) flex-col gap-2.5 overflow-y-auto px-4 pb-(--tools-room)">
          <section aria-labelledby="ai-home-greeting" className="mx-auto flex w-full max-w-[760px] shrink-0 flex-col gap-1.5">
            <div className={`flex items-center gap-3 ${home ? "justify-center" : ""}`}>
              <Mascot size={home ? 46 : 28} state={focused || prompt.trim() ? "listening" : "idle"} />
              <div className={`flex min-w-0 ${home ? "flex-col" : "flex-wrap items-center gap-x-3.5"}`}>
                <h2 id="ai-home-greeting" className={`font-semibold text-ink ${home ? "text-[20px] leading-[26px]" : "text-[13px] leading-5"}`}>
                  {name ? `Good to see you, ${name}` : "Good to see you"}
                </h2>
                {/* One fixed-height line, so the box below doesn't move when the property or Brain arrives. */}
                <div className="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink2">
                  {site ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0">Working on</span>
                      <Site site={selected?.siteUrl ?? site} className="font-semibold text-ink">
                        {site}
                      </Site>
                    </span>
                  ) : propertiesLoading ? (
                    <span>Loading your property…</span>
                  ) : (
                    <span>No property selected</span>
                  )}
                  {/* Held in place (invisible) until the answer arrives, so the centred line doesn't shift. */}
                  <span
                    aria-hidden={brain ? undefined : true}
                    className={`inline-flex ${brain ? "" : "invisible"}`}
                    title={
                      brain === "on"
                        ? `AI chat remembers your work and looks through ${site ? `${site}'s` : "the General"} Brain`
                        : brain === "off"
                          ? "AI chat won't look through the Brain: Memory is off in AI chat, or the local database isn't running"
                          : undefined
                    }
                  >
                    <StatusMark tone={brain === "off" ? "off" : "ok"}>Brain {brain ?? "on"}</StatusMark>
                  </span>
                </div>
              </div>
            </div>
            <div ref={boxWrap} className="w-full scroll-my-6">
              <PromptBox
                ref={box}
                value={prompt}
                onChange={change}
                onSend={send}
                onFocusChange={setFocused}
                sending={sending}
                stale={stale ? { from: stale, to: site } : null}
                placeholder={`Ask anything${site ? ` about ${site}` : ""}${home ? ", or pick a job below" : ""}`}
                aside={
                  pageContext && (
                    <div className={pageOn ? "w-full" : undefined}>
                      <PageContextChip context={pageContext} on={pageOn} onChange={setPageOn} />
                    </div>
                  )
                }
              />
            </div>
          </section>

          {home && <CapabilityCards site={site} current={prompt} onPick={fill} />}
          <InsightsTicker onAsk={fill} onShown={setShown} layout={layout} selected={card ? cardKey(card) : null} onSelect={setPicked} />
        </div>
      </Frame>
    </>
  );
}
