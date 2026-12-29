// On all three pages: an icon is only fetched from a site that a search service or an engine that saw
// only the question cited, or that the user typed. A site that an AI's words, a question, a topic or a
// brand name mentions shows an icon only if the app has it already. Also, no page loads anything from
// another site: an answer can name a picture, and loading it would tell that site the user read it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickView, readPageTools } from "@/components/v2/shell/pageTools";
import type { Fiber, Page } from "@/components/aivis/__tests__/pageRunner";
import { CITED, NAMED, PICTURE, unknown } from "./server";
import { open, pressEverything } from "./pages";

const icons = (page: Page) =>
  page.all().filter((f) => f.props["data-site-icon"]).map((f) => ({ mode: String(f.props["data-site-icon"]), src: String(page.all(f).find((c) => c.type === "img")?.props.src ?? "") }));
const of = (page: Page, host: string) => icons(page).filter((i) => i.src.includes(`d=${encodeURIComponent(host)}`));

/** Checks everything on the page, and returns how many icons of the site that's only named there are. */
function check(page: Page, what: string): number {
  for (const f of page.all() as Fiber[]) {
    assert.ok(!["iframe", "object", "embed", "script"].includes(String(f.type)), `${what}: <${String(f.type)}>`);
    assert.equal(f.props.dangerouslySetInnerHTML, undefined, what);
    if (f.type === "img") {
      assert.match(String(f.props.src), /^\/(brand-icons\/|api\/site-icon\?)/, what);
      assert.ok(!String(f.props.src).includes("pixel"), what);
    }
    if (f.type === "a") assert.match(String(f.props.href), /^(\/|https?:\/\/)/, `${what}: ${page.name(f)}`);
    if (f.type === "a" && f.props.target === "_blank") assert.match(String(f.props.rel), /noopener|noreferrer/, `${what}: ${page.name(f)}`);
  }
  for (const icon of of(page, NAMED)) {
    assert.equal(icon.mode, "saved", `${what}: the app would contact a site that's only named`);
    assert.match(icon.src, /&cached=1/, what);
  }
  return of(page, NAMED).length;
}

async function everyView(at: string, narrow = false): Promise<{ page: Page; named: number }> {
  const page = await open(at, { narrow });
  let named = check(page, at);
  for (const view of readPageTools().views.map((v) => v.value)) {
    pickView(view);
    await page.settle();
    named += check(page, `${at}, ${view}`);
  }
  return { page, named };
}

describe("AI Responses", () => {
  it("never fetches an icon for a site that's only named, and shows no picture from an answer", async () => {
    const { page, named } = await everyView("/geo/ai-responses?saved=run-1");
    assert.ok(named > 20, `only ${named} were found, so this checked too little`);
    pickView("side");
    await page.settle();
    assert.ok(page.all().some((f) => f.type === "a" && f.props.href === PICTURE), "the answer's picture is a link instead");
  });

  it("shows the icons of the sites its assistants cite, except when AI chat wrote the question", async () => {
    for (const [id, mode] of [["run-1", "any"], ["run-chat", "saved"]]) {
      const page = await open(`/geo/ai-responses?saved=${id}`);
      for (const view of ["side", "agreement", "full"]) {
        pickView(view);
        await page.settle();
        const cited = of(page, CITED);
        assert.ok(cited.length > 0, `${id} ${view} has the cited site`);
        for (const icon of cited) assert.equal(icon.mode, mode, `${id} ${view}`);
      }
    }
  });

  it("stays that way whatever is picked", async () => {
    for (const id of ["run-1", "run-chat"]) {
      const page = await open(`/geo/ai-responses?saved=${id}&view=agreement`);
      for (const name of [NAMED, CITED]) {
        for (const button of page.buttons().filter((b) => page.name(b).startsWith(name) && b.props["aria-pressed"] !== undefined)) {
          await page.press(button);
          check(page, `${id}: ${name}`);
          for (const icon of of(page, CITED)) assert.equal(icon.mode, id === "run-chat" ? "saved" : "any");
        }
      }
    }
  });
});

describe("Prompt Research", () => {
  it("never fetches an icon for a site its prompts or topic name", async () => {
    let named = 0;
    for (const narrow of [false, true]) named += (await everyView("/geo/prompt-research?saved=research-1", narrow)).named;
    assert.ok(named > 60, `only ${named} were found, so this checked too little`);
  });
});

describe("Brand Performance", () => {
  it("never fetches an icon for a brand, or for a site the analysis names", async () => {
    for (const narrow of [false, true]) {
      const { named, page } = await everyView("/geo/brand-performance/brand-2", narrow);
      assert.ok(named > 15, `only ${named} were found, so this checked too little`);
      await pressEverything(page, "a saved report");
      check(page, "a saved report, after pressing everything");
    }
  });

  it("shows the icons of the sites AI answers cite, but never asks for yours by an address AI chat may have chosen", async () => {
    const page = await open("/geo/brand-performance/brand-2");
    assert.deepEqual([...new Set(of(page, CITED).map((i) => i.mode))], ["any"]);
    assert.deepEqual([...new Set(of(page, "example.com").map((i) => i.mode))], ["saved"]);
  });

  it("never contacts the sites the built-in sample names", async () => {
    const { page } = await everyView("/geo/brand-performance");
    for (const view of ["report", "position"]) {
      pickView(view);
      await page.settle();
      for (const button of page.buttons().filter((b) => /Top cited domains/.test(page.name(b)))) await page.press(button);
      const any = icons(page).filter((i) => i.mode === "any").map((i) => i.src);
      // Only the address in the Domain box: the user's own property, or what they typed.
      assert.deepEqual(any.filter((src) => !src.includes("d=example.com")), [], view);
      if (view === "report") assert.ok(icons(page).some((i) => i.src.includes("d=weeklyreview.example&cached=1")), "the sample's own sites are there to check");
    }
    assert.deepEqual(unknown, []);
  });
});
