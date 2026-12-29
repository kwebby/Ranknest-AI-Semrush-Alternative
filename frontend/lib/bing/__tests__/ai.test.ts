// AI Performance CSV imports (lib/bing/aiPerformance): recognised by header row; BOM, quotes, `;` and tab
// separators, locale numbers and dates; Excel and unknown files refused with words; the sample files;
// keeping, replacing and removing imports (lib/bing/store, as JSON files in the scratch folder).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { AI_FILES_END, aiSampleFiles } from "@/sample/bing/ai";
import { EXCEL_MESSAGE, buildAiPerformance, decodeAiFile, parseAiCsv, parseAiFile, parseDates, parseDelimited, parseNumber, shareIn, shareUnitOf, toImport } from "../aiPerformance";
import { importAiFiles, removeAiKind } from "../service";
import { readAiPerformance } from "../store";

const enc = (s: string) => new TextEncoder().encode(s);
const sampleDir = path.resolve(process.cwd(), "sample/bing");

describe("numbers in any locale", () => {
  const cases: [string, boolean, number | null, boolean?][] = [
    ["1,234", true, 1234],
    ["1.234", true, 1234],
    ["1.234,5", false, 1234.5],
    ["1,234.5", false, 1234.5],
    ["1 234", true, 1234],
    ["1 234", true, 1234],
    ["1'234", true, 1234],
    ["12,5", false, 12.5],
    ["12.5", false, 12.5],
    ["0,125", false, 0.125],
    ["1.234.567", true, 1234567],
    ["1,234,567", false, 1234567],
    ["-3", false, -3],
    ["(3)", false, -3],
    ["", false, null],
    ["abc", false, null],
    ["1.2.3,4,5", false, null],
  ];
  for (const [raw, whole, want] of cases) {
    it(`"${raw}"${whole ? " (a count)" : ""} → ${want}`, () => assert.equal(parseNumber(raw, whole)?.value ?? null, want));
  }
  it("a percent sign is noted", () => {
    assert.deepEqual(parseNumber("12,5 %"), { value: 12.5, percent: true });
    assert.deepEqual(parseNumber("12.5%"), { value: 12.5, percent: true });
  });
});

describe("dates in any common format", () => {
  it("ISO, US, European, dotted and month names", () => {
    assert.deepEqual(parseDates(["2026-11-30", "2026/11/30", "11/30/2026", "30.11.2026", "Nov 30, 2026", "30 Nov 2026", "November 30 2026", "2026-11-30T00:00:00"]), Array(8).fill("2026-11-30"));
  });
  it("a/b/yyyy is month first, unless one row's first number is above 12: then the whole column is day first", () => {
    assert.deepEqual(parseDates(["01/02/2026", "03/04/2026"]), ["2026-01-02", "2026-03-04"]);
    assert.deepEqual(parseDates(["01/02/2026", "30/11/2026"]), ["2026-02-01", "2026-11-30"]);
  });
  it("impossible dates are none", () => {
    assert.deepEqual(parseDates(["2026-02-30", "13/13/2026", "yesterday", ""]), [null, null, null, null]);
  });
});

describe("parsing delimited text", () => {
  it("quotes may hold separators, doubled quotes and line breaks; blank lines go", () => {
    const rows = parseDelimited('Page,Citations\r\n"https://example.com/a,b",3\r\n\r\n"say ""hi""\nthere",4\n');
    assert.deepEqual(rows, [["Page", "Citations"], ["https://example.com/a,b", "3"], ['say "hi"\nthere', "4"]]);
  });
  it("the header row's most common separator wins: `;` and tab", () => {
    assert.deepEqual(parseDelimited("Date;Citations;Cited Pages\n30.11.2026;1.234;12,5"), [["Date", "Citations", "Cited Pages"], ["30.11.2026", "1.234", "12,5"]]);
    assert.deepEqual(parseDelimited("Page\tCitations\nhttps://example.com/\t7"), [["Page", "Citations"], ["https://example.com/", "7"]]);
  });
  it("Excel's leading sep=; / sep=, line names the separator and isn't a row", () => {
    assert.deepEqual(parseDelimited("sep=;\nDate;Citations;Cited Pages\n2026-11-30;5;2\n"), [["Date", "Citations", "Cited Pages"], ["2026-11-30", "5", "2"]]);
    assert.deepEqual(parseDelimited("sep=,\r\nPage,Citations\r\nhttps://example.com/a;b,3\r\n"), [["Page", "Citations"], ["https://example.com/a;b", "3"]]);
    assert.deepEqual(parseDelimited("﻿SEP=;\nPage;Citations\nx;1\n"), [["Page", "Citations"], ["x", "1"]], "after a BOM, in any case");
    const p = parseAiCsv("sep=;\nDate;Citations;Cited Pages\n2026-11-30;5;2\n");
    assert.ok(p.ok && p.kind === "overview" && p.rows.length === 1);
    assert.ok(parseAiFile(enc("sep=,\nPage,Citations\nhttps://example.com/,4\n"), "p.csv").ok);
  });
  it("a UTF-8 BOM, and UTF-16 with its BOM (Excel's Unicode text), are read", () => {
    assert.equal(decodeAiFile(new Uint8Array([0xef, 0xbb, 0xbf, ...enc("Page,Citations")])), "Page,Citations");
    const utf16 = new Uint8Array([0xff, 0xfe, ...[..."Page\tCitations"].flatMap((c) => [c.charCodeAt(0), 0])]);
    assert.equal(decodeAiFile(utf16), "Page\tCitations");
  });
});

describe("recognising a file by its header row", () => {
  it("the overview: days sorted, a day twice keeps the later row, its range from the dates", () => {
    const p = parseAiCsv("﻿Date,Citations,Cited Pages\n2026-11-02,10,3.5\n2026-11-01,8,2\n2026-11-02,12,4\nnot a day,5,1\n");
    assert.ok(p.ok && p.kind === "overview");
    assert.deepEqual(p.rows, [
      { date: "2026-11-01", citations: 8, citedPages: 2 },
      { date: "2026-11-02", citations: 12, citedPages: 4 },
    ]);
    assert.deepEqual(p.range, { startDate: "2026-11-01", endDate: "2026-11-02" });
    assert.equal(p.skipped, 1);
  });

  it("a German export: `;`, dotted dates, 1.234 citations and 12,5 cited pages", () => {
    const p = parseAiCsv('"Date";"Citations";"Cited Pages"\r\n"30.11.2026";"1.234";"12,5"\r\n"01.12.2026";"987";"9,25"\r\n');
    assert.ok(p.ok && p.kind === "overview");
    assert.deepEqual(p.rows, [
      { date: "2026-11-30", citations: 1234, citedPages: 12.5 },
      { date: "2026-12-01", citations: 987, citedPages: 9.25 },
    ]);
  });

  it("pages: summed per page, most cited first, a Total row left out", () => {
    const p = parseAiCsv("Page,Citations\nhttps://example.com/b,3\nhttps://example.com/a,5\nhttps://example.com/b,4\nTotal,12\n");
    assert.ok(p.ok && p.kind === "pages");
    assert.deepEqual(p.rows, [
      { page: "https://example.com/b", citations: 7 },
      { page: "https://example.com/a", citations: 5 },
    ]);
  });

  it("queries: intent, topic and citation share as 0–1, from 12,5 %, 12.5 or 0.125 (one way per file); extra columns ignored", () => {
    const p = parseAiCsv("Grounding Query;Intent;Topic;Subtopic;Citations;Citation Share\nhow to pitch a tent;Learn and Solve;Tents;Pitching;1.204;12,5 %\nbest tent;Commercial;Tents;;30;4 %\nno share;Informational;Tents;;1;\n");
    assert.ok(p.ok && p.kind === "queries");
    assert.deepEqual(p.rows[0], { query: "how to pitch a tent", intent: "Learn and Solve", topic: "Tents", citations: 1204, share: 0.125 });
    assert.equal(p.rows[1].share, 0.04);
    assert.equal(p.rows[2].share, null);
    const plain = parseAiCsv("Grounding Query,Citations,Citation Share\ntent pegs,2,12.5\nstakes,1,3\n");
    assert.ok(plain.ok && plain.kind === "queries" && plain.rows[0].share === 0.125 && plain.shareUnit === "percent");
    const fractions = parseAiCsv("Grounding Query,Citations,Citation Share\nbest tent,30,0.125\nstakes,1,0.5\n");
    assert.ok(fractions.ok && fractions.kind === "queries" && fractions.rows[0].share === 0.125 && fractions.shareUnit === "fraction");
  });

  it("Citation Share is read one way for the whole column: a lone 0.8 or 1 is a fraction only when every value is 0–1", () => {
    const read = (shares: string[]) => {
      const p = parseAiCsv(`Grounding Query,Citations,Citation Share\n${shares.map((s, i) => `q${i},${10 - i},"${s}"`).join("\n")}\n`);
      assert.ok(p.ok && p.kind === "queries");
      return { unit: p.shareUnit, shares: p.rows.map((r) => r.share) };
    };
    // All 0–1: fractions, so 0.8 is 80% and 1 is 100% (before: 1 was read as 1%).
    assert.deepEqual(read(["0.8", "1", "0.25"]), { unit: "fraction", shares: [0.8, 1, 0.25] });
    // One value above 1: the whole column is percent, so 0.8 is 0.8% and 1 is 1% (before: 0.8 was 80%).
    assert.deepEqual(read(["0.8", "1", "12.5"]), { unit: "percent", shares: [0.008, 0.01, 0.125] });
    // Every value has a % sign: percent, even when all are small.
    assert.deepEqual(read(["0,8 %", "1%"]), { unit: "percent", shares: [0.008, 0.01] });
    // No share at all: nothing decided.
    assert.deepEqual(read(["", ""]), { unit: null, shares: [null, null] });
    assert.equal(shareUnitOf(["0.8", "1"]), "fraction");
    assert.equal(shareIn("0.8", "percent"), 0.008);
  });

  it("the import result says how Citation Share was read", async () => {
    const result = await importAiFiles("sc-domain:share-unit.example", [
      { name: "fractions.csv", bytes: enc("Grounding Query,Citations,Citation Share\nbest tent,30,0.8\nstakes,1,1\n") },
    ]);
    const [f] = result.files;
    assert.ok(f.ok && f.kind === "queries");
    assert.equal(f.shareUnit, "fraction");
    assert.match(f.note ?? "", /Citation share read as fractions/);
    assert.equal(result.aiPerformance?.queries?.shareUnit, "fraction");
    const pct = await importAiFiles("sc-domain:share-unit.example", [{ name: "pct.csv", bytes: enc("Grounding Query,Citations,Citation Share\nbest tent,30,12.5%\n") }]);
    assert.ok(pct.files[0].ok && pct.files[0].note === "Citation share read as percent");
  });

  it("Bing's UI column keys (Query, CitationRate) are recognised too, in any case", () => {
    const p = parseAiCsv("QUERY,intent,TOPIC,citations,CitationRate\nq,Research,T,3,4%\n");
    assert.ok(p.ok && p.kind === "queries" && p.rows[0].share === 0.04);
  });

  it("unknown headers are refused, naming what was found and what's expected", () => {
    const p = parseAiCsv("Keyword,Clicks,Impressions\nx,1,2\n");
    assert.ok(!p.ok);
    assert.match(p.message, /"Keyword", "Clicks", "Impressions"/);
    assert.match(p.message, /Grounding Query, Intent, Topic, Citations, Citation Share/);
  });

  it("an empty file, or one with no readable row, is refused", () => {
    assert.ok(!parseAiCsv("").ok);
    assert.ok(!parseAiCsv("Date,Citations\nsoon,x\n").ok);
    assert.ok(!parseAiCsv("Page,Citations\n,\n").ok);
  });

  it("Excel files get the export-as-CSV message, by name or by their first bytes", () => {
    for (const result of [
      parseAiFile(enc("Page,Citations\n"), "AI Performance.xlsx"),
      parseAiFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "export.csv"),
      parseAiFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2]), "old"),
      parseAiCsv("whatever", "book.XLS"),
    ]) {
      assert.ok(!result.ok);
      assert.equal(result.message, EXCEL_MESSAGE);
    }
    assert.match(EXCEL_MESSAGE, /export it|Export → CSV/);
  });

  it("a file bigger than 5 MB is refused", () => {
    const r = parseAiFile(new Uint8Array(5 * 1024 * 1024 + 1), "big.csv");
    assert.ok(!r.ok && /larger than 5 MB/.test(r.message));
  });
});

describe("the sample files (sample/bing/ai-*.csv)", () => {
  it("are what sample/bing/ai.ts makes for their day", () => {
    for (const f of aiSampleFiles(AI_FILES_END)) assert.equal(readFileSync(path.join(sampleDir, `ai-${f.kind}.csv`), "utf8"), f.text, f.kind);
  });

  it("read as 90 days, 15 pages and 30 queries; the pages add up to the days' citations", () => {
    const read = (kind: string) => parseAiFile(new Uint8Array(readFileSync(path.join(sampleDir, `ai-${kind}.csv`))), `ai-${kind}.csv`);
    const o = read("overview"), p = read("pages"), q = read("queries");
    assert.ok(o.ok && o.kind === "overview" && p.ok && p.kind === "pages" && q.ok && q.kind === "queries");
    assert.equal(o.rows.length, 90);
    assert.deepEqual(o.range, { startDate: "2026-09-02", endDate: "2026-11-30" });
    assert.equal(p.rows.length, 15);
    assert.equal(q.rows.length, 30);
    const total = o.rows.reduce((s, r) => s + r.citations, 0);
    assert.equal(p.rows.reduce((s, r) => s + r.citations, 0), total);
    assert.ok(q.rows.reduce((s, r) => s + r.citations, 0) < total, "grounding queries are a sample");
    assert.ok(q.rows.every((r) => r.intent && r.topic && r.share !== null && r.share > 0 && r.share < 1));
    assert.ok(new Set(q.rows.map((r) => r.intent)).size >= 6, "Bing's intents are all there");
  });

  it("the summary adds them up", () => {
    const now = "2026-12-01T00:00:00Z";
    const parsed = aiSampleFiles(AI_FILES_END).map((f) => parseAiCsv(f.text, f.name));
    const [o, p, q] = parsed.map((x) => (x.ok ? toImport(x, "f.csv", now) : null));
    const ai = buildAiPerformance("sc-domain:example.com", o as never, p as never, q as never)!;
    assert.equal(ai.summary.days, 90);
    assert.equal(ai.summary.pages, 15);
    assert.equal(ai.summary.queries, 30);
    assert.equal(ai.summary.citations, (o as { rows: { citations: number }[] }).rows.reduce((s, r) => s + r.citations, 0));
    assert.ok(ai.summary.avgCitedPages! > 7 && ai.summary.avgCitedPages! < 16);
    assert.equal(ai.summary.intents.reduce((s, i) => s + i.queries, 0), 30);
    assert.ok(ai.summary.intents[0].citations >= ai.summary.intents[1].citations);
    assert.equal(buildAiPerformance("x", null, null, null), null);
  });
});

describe("keeping imports per property and kind", () => {
  const SITE = "sc-domain:imports.example";
  const files = () => aiSampleFiles(AI_FILES_END).map((f) => ({ name: f.name, bytes: enc(f.text) }));

  it("imports each file as its kind, with its time and range; bad files are said, not kept", async () => {
    const result = await importAiFiles(SITE, [...files(), { name: "keywords.csv", bytes: enc("Keyword,Clicks\nx,1\n") }, { name: "book.xlsx", bytes: enc("PK") }], { startDate: "2026-09-02", endDate: "2026-11-30" });
    assert.deepEqual(
      result.files.map((f) => (f.ok ? `${f.fileName}: ${f.kind} ${f.rows}` : `${f.fileName}: refused`)),
      ["AI Performance - Citations.csv: overview 90", "AI Performance - Pages.csv: pages 15", "AI Performance - Grounding queries.csv: queries 30", "keywords.csv: refused", "book.xlsx: refused"],
    );
    const ai = (await readAiPerformance(SITE))!;
    assert.equal(ai.overview?.range?.startDate, "2026-09-02");
    assert.deepEqual(ai.pages?.range, { startDate: "2026-09-02", endDate: "2026-11-30" }, "the range the user gave");
    assert.ok(Date.parse(ai.queries!.importedAt) > Date.now() - 60_000);
  });

  it("re-importing a kind replaces only that kind", async () => {
    const before = (await readAiPerformance(SITE))!;
    await importAiFiles(SITE, [{ name: "pages-2.csv", bytes: enc("Page,Citations\nhttps://example.com/new,5\n") }]);
    const after = (await readAiPerformance(SITE))!;
    assert.deepEqual(after.pages?.rows, [{ page: "https://example.com/new", citations: 5 }]);
    assert.equal(after.pages?.range, null);
    assert.deepEqual(after.overview, before.overview);
    assert.deepEqual(after.queries, before.queries);
  });

  it("removing a kind removes it only; removing them all leaves nothing", async () => {
    let ai = await removeAiKind(SITE, "pages");
    assert.equal(ai?.pages, null);
    assert.ok(ai?.overview && ai.queries);
    await removeAiKind(SITE, "overview");
    ai = await removeAiKind(SITE, "queries");
    assert.equal(ai, null);
    assert.equal(await readAiPerformance(SITE), null);
  });

  it("two files of the same kind in one upload: the later one is kept, the earlier one is said to be replaced", async () => {
    const site = "sc-domain:twice.example";
    const result = await importAiFiles(site, [
      { name: "pages-old.csv", bytes: enc("Page,Citations\nhttps://twice.example/old,9\n") },
      { name: "days.csv", bytes: enc("Date,Citations,Cited Pages\n2026-11-30,5,2\n") },
      { name: "pages-new.csv", bytes: enc("Page,Citations\nhttps://twice.example/new,4\n") },
    ]);
    const [old, days, fresh] = result.files;
    assert.ok(!old.ok, "not ok for both");
    assert.equal(old.replacedBy, "pages-new.csv");
    assert.equal(old.kind, "pages");
    assert.match(old.message, /Not kept: pages-new\.csv, later in this upload, is also cited pages and replaced it/);
    assert.ok(days.ok && fresh.ok && fresh.kind === "pages");
    assert.deepEqual(result.aiPerformance?.pages?.rows, [{ page: "https://twice.example/new", citations: 4 }]);
    assert.equal(result.aiPerformance?.pages?.fileName, "pages-new.csv");
  });

  it("another property's imports are its own", async () => {
    await importAiFiles("sc-domain:one.example", [{ name: "p.csv", bytes: enc("Page,Citations\nhttps://one.example/,1\n") }]);
    assert.equal(await readAiPerformance("sc-domain:two.example"), null);
    assert.equal((await readAiPerformance("sc-domain:one.example"))?.pages?.rowCount, 1);
  });
});
