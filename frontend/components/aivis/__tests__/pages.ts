// Opens AI Visibility's real pages for the tests, against the made-up server.
import { after } from "node:test";
import { createElement } from "react";
import { Page, followed, go, setWide } from "./pageRunner";
import { calls, unknown, world, type World } from "./server";

// After the two above, which set up the browser's parts and the server.
const { OverviewPage } = await import("../track/OverviewPage");
const { MentionsPage } = await import("../track/MentionsPage");
const { KeywordsPage } = await import("../track/KeywordsPage");
const { ResultsPage } = await import("../track/ResultsPage");
const { CompetitorsPage } = await import("../track/CompetitorsPage");
const { CitedPagesPage } = await import("../track/PagesIdeasPages");

export const BASE = "/geo/ai-visibility";
const PAGES: Record<string, () => unknown> = {
  "": OverviewPage,
  "/mentions": MentionsPage,
  "/keywords": KeywordsPage,
  "/results": ResultsPage,
  "/competitors": CompetitorsPage,
  "/pages": CitedPagesPage,
};

export interface Opened {
  page: Page;
  section: string;
}

const USUAL: World = { ...world };
let last: Page | null = null;
// A page whose run is going asks how far it is every few seconds, which would keep Node from finishing.
after(() => last?.close());

/** Opens a page at its address ("/keywords?view=board"). Closes the one before, and forgets its requests. */
export async function open(at: string, options: Partial<World> & { narrow?: boolean } = {}): Promise<Page> {
  last?.close();
  const { narrow, ...state } = options;
  Object.assign(world, USUAL, state);
  setWide(!narrow);
  calls.length = 0;
  followed.length = 0;
  unknown.length = 0;
  go(BASE + at);
  const section = at.split("?")[0];
  last = new Page(createElement(PAGES[section] as () => null));
  await last.settle();
  return last;
}

/** Every page, in every view, and every link to one that the app has. */
export const ADDRESSES = [
  "", "?view=table", "?run=run-1", "?target=rival.example",
  "/results", "/results?view=matrix", "/results?show=rank_uncited", "/results?search=tents&run=run-1", "/results?target=rival.example&view=matrix",
  "/keywords", "/keywords?view=board", "/keywords?kind=all&recheck=1", "/keywords?kind=changed", "/keywords?view=board&kind=changed", "/keywords?view=board&recheck=1", "/keywords?target=rival.example", "/keywords?target=rival.example&view=board",
  "/competitors", "/competitors?view=share", "/competitors?view=board", "/competitors?target=rival.example&view=share",
  "/pages", "/pages?view=map", "/pages?run=run-1&view=map",
  "/mentions", "/mentions?view=feed", "/mentions?view=timeline", "/mentions?tab=prompts", "/mentions?tab=mentions", "/mentions?tab=sov", "/mentions?tab=pages", "/mentions?tab=compare", "/mentions?tab=brands", "/mentions?tab=months",
  "/mentions?q=tents", "/mentions?tab=compare&q=tents", "/mentions?target=rival.example", "/mentions?target=rival.example&tab=compare&view=timeline",
];
