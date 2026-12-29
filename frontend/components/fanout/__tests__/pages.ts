// Opens Query Fan-Out's real pages for the tests, against the made-up server.
import { after } from "node:test";
import { createElement } from "react";
import { Page, followed, go, setWide } from "@/components/aivis/__tests__/pageRunner";
import { calls, forget, holdNothing, unknown, world, type World } from "./server";
import { setProperty } from "./stubs/property";

// After the two above, which set up the browser's parts and the server.
const { QueriesPage } = await import("../QueriesPage");
const { KeywordPage } = await import("../KeywordPage");
const { OpportunitiesPage } = await import("../OpportunitiesPage");
const { GroundingPage } = await import("../GroundingPage");
const { ComparePage } = await import("../grounding/ComparePage");
const { HistoryPage } = await import("../HistoryPage");
const { forgetLookups } = await import("../lookups");
const { forgetReports } = await import("../grounding/reports");

export const BASE = "/geo/query-fan-out";
const PAGES: Record<string, () => unknown> = {
  "": QueriesPage,
  "/keyword": KeywordPage,
  "/opportunities": OpportunitiesPage,
  "/grounding": GroundingPage,
  "/grounding/compare": ComparePage,
  "/history": HistoryPage,
};

const USUAL: World = { ...world };
let last: Page | null = null;
// A page that's reading other pages asks how far it is every second, which would keep Node from finishing.
after(() => last?.close());

/**
 * Opens a page at its address ("/keyword?q=tents"). Closes the one before, and forgets its requests and
 * what's kept outside the pages. `keep`: goes there without reloading the app, so all of that stays, the
 * property too.
 */
export async function open(at: string, options: Partial<World> & { narrow?: boolean; noProperty?: boolean; keepBought?: boolean; keep?: boolean } = {}): Promise<Page> {
  last?.close();
  const { narrow, noProperty, keepBought, keep, ...state } = options;
  if (keep) {
    Object.assign(world, state);
    go(BASE + at);
    last = new Page(createElement(PAGES[at.split("?")[0]] as () => null));
    await last.settle();
    return last;
  }
  Object.assign(world, USUAL, state);
  holdNothing();
  forgetLookups();
  forgetReports();
  if (!keepBought) forget();
  setWide(!narrow);
  setProperty(!noProperty);
  window.sessionStorage.removeItem(HANDOFF);
  calls.length = 0;
  followed.length = 0;
  unknown.length = 0;
  go(BASE + at);
  last = new Page(createElement(PAGES[at.split("?")[0]] as () => null));
  await last.settle();
  return last;
}

const HANDOFF = "seofy.chat.handoff";
/** Whether a message was handed to AI chat, which would answer it at once. */
export const handedOver = (): boolean => window.sessionStorage.getItem(HANDOFF) !== null || window.location.pathname === "/ai/chat";

/** Every page, in every view, and every kind of link to one. The last few are what an unkind link could hold. */
export const ADDRESSES = [
  "", "?view=map", "?view=engines", "?view=unknown",
  "/opportunities", "/opportunities?view=board", "/opportunities?view=map",
  "/grounding", "/grounding?view=matrix", "/grounding?view=board", "/grounding?platform=chatgpt&state=fixable", "/grounding?state=retrieved&view=board",
  "/grounding/compare", "/grounding/compare?keyword=tents", "/grounding/compare?keyword=tents&view=depth", "/grounding/compare?keyword=nothing%20cited",
  "/history", "/history?view=timeline",
  "/keyword", "/keyword?q=tents", "/keyword?q=tents&run=run-1", "/keyword?q=tents&run=no-longer-saved", "/keyword?q=tents&view=map", "/keyword?q=tents&run=run-1&view=board", "/keyword?q=a%20new%20keyword",
  "/keyword?q=tents&fresh=1&run=new&engines=claude,gemini&approvedHigh=99&approvedAi=true&action=run",
  "/opportunities?action=analyze&approvedCalls=9&analyze=1",
  "/grounding/compare?keyword=tents&action=report&approved=true&read=1&id=c1",
  "?action=track&queries=tents&write=1",
];
