// The page opens on a built-in sample with made-up numbers. Nobody may take it for a real report: a
// banner and every card say so, and so do its export, notes and questions. It's never in the saved
// reports, and a real report never says Sample.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { followed, type Page } from "@/components/aivis/__tests__/pageRunner";
import { calls } from "@/components/airesponses/__tests__/server";
import { open, placeholder } from "@/components/airesponses/__tests__/pages";
import { pickProperty } from "@/components/airesponses/__tests__/stubs/property";
import { demoBrandPerfReport } from "@/lib/geo/brandperf-demo";
import { pageQuestion, pickView, readPageTools } from "@/components/v2/shell/pageTools";
import { exportName, itemFor, type BrandPick } from "../model";

const BASE = "/geo/brand-performance";
const banner = (page: Page) => page.all().find((f) => f.props.role === "note" && f.props["aria-label"] === "This is a sample report");
/** The report's cards: each heading, with what's written beside it. */
const headings = (page: Page) => page.all().filter((f) => f.type === "h2").map((f) => page.name(f));

describe("the sample", () => {
  it("is what the page opens on, with its content unchanged", async () => {
    const page = await open(BASE);
    const text = page.text();
    for (const part of ["BrightSpecs", "Lumeno Optical", "ClearFrames", "Lensmark", "29%", "Home try-on", "weeklyreview.example", "Close the strong-prescription narrative gap", "example leads its category"]) assert.ok(text.includes(part), part);
  });

  it("says it's a sample in a banner that stays in view, and on every card, in every view", async () => {
    for (const narrow of [false, true]) {
      const page = await open(BASE, { narrow });
      for (const view of ["report", "position"]) {
        pickView(view);
        await page.settle();
        const note = banner(page);
        assert.ok(note, `${view} has the banner`);
        assert.match(String(note.props.className), /\bsticky\b/, "it stays in view");
        assert.match(page.text(note), /^Sample report\. Enter a domain and run a live analysis\. Every number below is made up\./);
        assert.match(page.text(note), /isn’t one of your saved reports/);
        // The details panel's own sections, and the form, hold no sample numbers by themselves.
        const cards = page.all().filter((f) => f.type === "section" && f.props["aria-label"] !== "New report");
        const numbers = cards.filter((f) => /\d/.test(page.text(f)));
        assert.ok(numbers.length >= (view === "report" ? 12 : 2), `${numbers.length} cards`);
        for (const card of numbers) assert.ok(page.text(card).includes("Sample"), `${view}: ${page.text(card).slice(0, 60)}`);
        if (!narrow) assert.ok(page.text(page.all().find((f) => f.type === "aside")).includes("Sample"), "the details panel too");
      }
    }
  });

  it("says so in its file, notes, copies and questions", async () => {
    const report = demoBrandPerfReport("example.com", "example", "United States", "en", "2026-11-24T09:00:00.000Z");
    assert.equal(exportName(report), "sample-brand-performance-example.com");
    assert.equal(exportName({ ...report, demo: false }), "brand-performance-example.com");
    const picks: BrandPick[] = [{ kind: "summary" }, { kind: "brand", brand: "BrightSpecs" }, { kind: "driver", name: "Home try-on" }, { kind: "opportunity", index: 0 }, { kind: "strengths" }, { kind: "weaknesses" }, { kind: "drivers" }, { kind: "domains" }];
    for (const pick of picks) {
      assert.equal(itemFor(report, pick)?.source, "Brand performance (sample report, made-up numbers)", pick.kind);
      assert.equal(itemFor({ ...report, demo: false }, pick)?.source, "Brand performance", pick.kind);
    }
    await open(BASE);
    assert.equal(readPageTools().exportLabel, "Export the sample comparison as CSV");
    assert.ok(!/29%|88/.test(pageQuestion() ?? ""), "Ask AI never gets its numbers");
  });

  it("is never one of the saved reports, and its banner links to the newest of those", async () => {
    const page = await open(BASE);
    const link = page.all(banner(page)).find((f) => f.type === "a")!;
    assert.equal(link.props.href, `${BASE}/brand-2`);
    pickView("saved");
    await page.settle();
    assert.ok(!banner(page), "no banner");
    assert.ok(!page.text().includes("BrightSpecs"));
    assert.ok(!page.text().includes("Sample"));
  });

  it("follows the property picked in the sidebar, and replaces another property's report", async () => {
    const page = await open(BASE);
    pickProperty("other.example");
    await page.settle();
    assert.equal(placeholder(page, "example.com").props.value, "other.example");
    assert.ok(page.text().includes("other leads its category"));
    assert.ok(banner(page));

    const real = await open(BASE, { found: true });
    await real.press(real.button("Analyze"));
    assert.ok(!banner(real), "the real report has no banner");
    assert.ok(!real.text().includes("leads its category"));
    // Example.com's report mustn't stay open while another property is selected.
    pickProperty("other.example");
    await real.settle();
    assert.ok(banner(real));
    assert.ok(real.text().includes("other leads its category"));
    assert.ok(!real.text().includes("Example Outdoors"));
  });
});

describe("a real report", () => {
  it("never says Sample, whether it's new, saved or on its own page", async () => {
    for (const [at, found] of [[BASE, false], [BASE, true], [`${BASE}/brand-2`, false]] as const) {
      const page = await open(at, { found });
      if (at === BASE) await page.press(page.button("Analyze"));
      for (const view of readPageTools().views.map((v) => v.value)) {
        pickView(view);
        await page.settle();
        assert.ok(!banner(page), "no banner");
        assert.ok(!/sample/i.test(page.text()), `${at} ${view}: ${headings(page).join(" | ")}`);
      }
    }
  });

  it("isn't mistaken for one when DataForSEO isn't set up", async () => {
    const page = await open(BASE, { job: "demo" });
    await page.press(page.button("Analyze"));
    assert.ok(page.text(banner(page)).includes("add DataForSEO + AI credentials in Settings → API Keys"), "it says why");
    assert.ok(!page.text().includes("Fresh analysis"));
    assert.ok(!page.all().some((f) => f.type === "a" && page.name(f).includes("Permalink")));
    assert.equal(calls.filter((c) => c.method === "POST").length, 1);
    assert.deepEqual(followed, []);
  });
});
